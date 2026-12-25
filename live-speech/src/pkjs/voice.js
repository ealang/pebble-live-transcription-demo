// One dictation may span several native microphone streams.
var realtime = require('./realtime_transcription');
var KEY_KEY = 'tsd_openai_key';
var MODEL_KEY = 'tsd_openai_model';
var DEFAULT_MODEL = 'gpt-live-transcribe';

function hasKey() { return !!localStorage.getItem(KEY_KEY); }

function fit(text, limit) {
  var bytes = 0, end = 0;
  while (end < text.length) {
    var c = text.charCodeAt(end);
    var pair = c >= 0xD800 && c <= 0xDBFF && end + 1 < text.length;
    var size = pair ? 4 : c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
    if (bytes + size > limit) break;
    bytes += size;
    end += pair ? 2 : 1;
  }
  return text.slice(0, end);
}

function init(options) {
  options = options || {};
  var provider = {
    key: options.key || function() { return localStorage.getItem(KEY_KEY); },
    model: options.model || function() { return localStorage.getItem(MODEL_KEY) || DEFAULT_MODEL; }
  };
  var active = null, nextId = 0;
  var packets = [];

  // Serialize just the radio writes, not the recordings. Retries reuse the
  // packet number and do not repeat the JS event.
  function send(attempt) {
    var packet = packets[0];
    function next() {
      packets.shift();
      if (packets.length) send(1);
    }
    Pebble.sendAppMessage(packet, next, function() {
      if (attempt >= 6) return next();
      setTimeout(function() { send(attempt + 1); }, 350);
    });
  }

  function publish(s, kind, text) {
    var packet = {LIVE_VOICE_STREAM: s.id, LIVE_VOICE_EVENT: kind, LIVE_VOICE_INDEX: ++s.serial};
    if (text !== undefined) packet.LIVE_VOICE_TEXT = text;
    if (packets.push(packet) === 1) send(1);
    if (options.onEvent) options.onEvent(kind, text);
  }

  function end(s, kind, error) {
    if (active !== s) return;
    active = null;
    clearTimeout(s.timer);
    if (s.provider) s.provider.cancel();
    publish(s, kind, error);
  }

  function providerEvent(s, kind, text) {
    if (active !== s) return;
    if (kind === 'error') return end(s, 'error', text);
    if (kind === 'complete') return end(s, 'completed');
    while (text) {
      var part = fit(text, 360);
      publish(s, 'text', part);
      text = text.slice(part.length);
    }
  }

  // A stop by itself is just a pause. The command and the final audio
  // travel independently; wait for both, including any resumed stream.
  function drain(s) {
    if (!s.command || s.listening || s.starts < s.expected) return;
    clearTimeout(s.timer);
    if (s.command === 'cancel') return end(s, 'cancelled');
    s.provider.stop();
  }

  Pebble.addEventListener('audiostreamstart', function(e) {
    if (active) {
      active.listening = true;
      active.starts++;
      return;
    }
    var s = {id: ++nextId, serial: 0, listening: true, starts: 1};
    active = s;
    // Bound abandoned sessions if the watch exits without its end command.
    s.timer = setTimeout(function() { end(s, 'error', 'Recording timed out'); }, 630000);
    publish(s, 'started');
    s.provider = realtime.start(provider, e && e.sampleRate, function(kind, text) {
      providerEvent(s, kind, text);
    });
  });
  Pebble.addEventListener('audiostream', function(e) {
    if (active && active.listening) active.provider.write(e.data);
  });
  Pebble.addEventListener('audiostreamstop', function() {
    if (!active) return;
    active.listening = false;
    drain(active);
  });
  Pebble.addEventListener('appmessage', function(e) {
    var p = e.payload || {};
    var s = active, command = p.LIVE_VOICE_END;
    if (!s || p.LIVE_VOICE_STREAM !== s.id) return;
    if (command === 'error') return end(s, 'error', 'Recording failed on watch');
    if (command !== 'finish' && command !== 'cancel') return;
    if (s.command && (s.command === 'cancel' || command === 'finish')) return;
    s.command = command;
    s.expected = p.LIVE_VOICE_INDEX || 1;
    if (command === 'cancel') s.provider.cancel();
    clearTimeout(s.timer);
    s.timer = setTimeout(function() { end(s, 'error', 'Missing audio stop'); }, 5000);
    drain(s);
  });
}

module.exports = {KEY_KEY: KEY_KEY, MODEL_KEY: MODEL_KEY, DEFAULT_MODEL: DEFAULT_MODEL,
  hasKey: hasKey, init: init};
