// Bridge the provider to the same ordered event stream on JS and the watch.
var realtime = require('./realtime_transcription');
var KEY_KEY = 'tsd_openai_key';
var MODEL_KEY = 'tsd_openai_model';
var DEFAULT_MODEL = 'gpt-live-transcribe';

function hasKey() { return !!localStorage.getItem(KEY_KEY); }
function sendReady() {
  Pebble.sendAppMessage({LIVE_VOICE_READY: 1}, function() {}, function() {});
}

function init(options) {
  options = options || {};
  var run = null, queue = [], sending = false;
  var transport = realtime.create({
    key: options.key || function() { return localStorage.getItem(KEY_KEY); },
    model: options.model || function() { return localStorage.getItem(MODEL_KEY) || DEFAULT_MODEL; },
    emit: emit
  });

  function notify(kind, text) {
    if (!options.onEvent) return;
    options.onEvent(kind, text, run.id);
  }

  function end(kind, reason) {
    run.ended = true;
    queue = [];
    transport.cancel(run.id);
    notify(kind, reason);
  }

  // Only one packet in flight. Retrying a packet never replays a JS callback.
  function pump() {
    if (sending || !queue.length) return;
    var packet = queue[0];
    sending = true;
    Pebble.sendAppMessage(packet.data, function() {
      sending = false;
      if (queue[0] === packet) {
        queue.shift();
        if (packet.data.LIVE_VOICE_COUNT !== undefined) end('finished');
      }
      pump();
    }, function() {
      sending = false;
      if (queue[0] !== packet) return pump();
      if (++packet.attempts >= 6) {
        queue.shift();
        if (!run.ended) emit(run.id, 'error', 'Could not deliver transcription');
        return;
      }
      sending = true;
      setTimeout(function() { sending = false; pump(); }, 350);
    });
  }

  function emit(id, kind, text) {
    if (!run || run.id !== id || run.ended) return;
    var p = {LIVE_VOICE_SESSION: id};
    if (kind === 'delta') {
      p.LIVE_VOICE_INDEX = run.count++;
      p.LIVE_VOICE_TEXT = text;
      notify('text', text);
    } else if (kind === 'finished') {
      p.LIVE_VOICE_COUNT = run.count;
    } else if (kind === 'error') {
      p.LIVE_VOICE_ERROR = text;
      end('error', text);
    } else if (kind === 'hint') {
      p.LIVE_VOICE_HINT = text;
    } else if (kind === 'armed') {
      p.LIVE_VOICE_ARMED = 1;
    } else return;
    queue.push({data: p, attempts: 0});
    pump();
  }

  Pebble.addEventListener('ready', sendReady);
  transport.init();
  Pebble.addEventListener('appmessage', function(event) {
    var p = (event && event.payload) || {};
    var id = p.LIVE_VOICE_SESSION, cmd = p.LIVE_VOICE_CMD;
    if (typeof id !== 'number') return;
    if (cmd === 1 || cmd === 4) {
      if (run && run.id === id) return; // START retry
      if (run && !run.ended) end('cancelled');
      queue = [];
      run = {id: id, count: 0, ended: false};
      notify('started');
      transport.begin(id, cmd === 4);
    } else if (run && run.id === id && !run.ended) {
      if (cmd === 2) transport.stop(id, p.LIVE_VOICE_STREAMS);
      if (cmd === 3) end('cancelled');
    }
  });
}

module.exports = {KEY_KEY: KEY_KEY, MODEL_KEY: MODEL_KEY, DEFAULT_MODEL: DEFAULT_MODEL,
  hasKey: hasKey, init: init, sendReady: sendReady};
