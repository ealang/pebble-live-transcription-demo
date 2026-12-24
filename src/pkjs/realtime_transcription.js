// One connection per dictation. Only an explicit finish commits the audio.
var SECRET_URL = 'https://api.openai.com/v1/realtime/client_secrets';
var SOCKET_URL = 'wss://api.openai.com/v1/realtime?intent=transcription';
var OPENAI_RATE = 24000;
var BACKLOG_LIMIT = 30 * OPENAI_RATE * 2;
var FINISH_MS = 18000;
var ACCESS_DENIED = 'Allow api.openai.com in the Pebble app, then retry.';

function toBytes(data) {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (data && data.buffer instanceof ArrayBuffer) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof data === 'string') {   // base64, as the Pebble app delivers it
    var raw = atob(data), out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  return new Uint8Array(0);
}

function base64(bytes) {
  var raw = '';
  for (var i = 0; i < bytes.length; i += 4096) {
    raw += String.fromCharCode.apply(null, bytes.subarray(i, i + 4096));
  }
  return btoa(raw);
}

// pcm16le at the watch's rate to pcm16le at OpenAI's, by linear interpolation.
// The position and the last sample carry over, so pieces join without a click.
function resample(s, bytes) {
  var count = bytes.length >> 1;
  if (!count) return new Uint8Array(0);
  function sample(i) {
    if (i < 0) return s.last;
    return (bytes[2 * i] | (bytes[2 * i + 1] << 8)) << 16 >> 16;
  }
  var step = s.sampleRate / OPENAI_RATE;
  var out = new Uint8Array(2 * (Math.ceil((count - s.position) / step) + 1));
  var n = 0;
  var position = s.position;
  while (position <= count - 1) {
    var whole = Math.floor(position), part = position - whole;
    var a = sample(whole);
    var value = part > 0 ? Math.round(a + (sample(whole + 1) - a) * part) : a;
    out[n++] = value & 0xff;
    out[n++] = (value >> 8) & 0xff;
    position += step;
  }
  s.position = position - count;
  s.last = sample(count - 1);
  return out.subarray(0, n);
}

function start(options, sampleRate, emit) {
  var s = {
    socket: null, live: false, stopped: false, committed: false, closed: false,
    commitId: null, earlyId: null, sentAudio: false,
    sampleRate: sampleRate || 16000, position: 0, last: 0,
    backlog: [], backlogSize: 0
  };

  function close(error, discard) {
    if (s.closed) return;
    s.closed = true;
    clearTimeout(s.timer);
    s.backlog = [];
    if (s.socket) {
      var ws = s.socket;
      s.socket = null;
      try { ws.close(); } catch (e) { /* already closed */ }
    }
    if (!discard) emit(error ? 'error' : 'complete', error);
  }

  function addAudio(bytes) {
    if (!bytes.length || !s.socket) return;
    s.sentAudio = true;
    s.socket.send(JSON.stringify({type: 'input_audio_buffer.append', audio: base64(bytes)}));
  }

  function commitIfReady() {
    if (s.closed || s.committed || !s.stopped || !s.live) return;
    if (!s.sentAudio) return close();
    s.committed = true;
    s.socket.send(JSON.stringify({type: 'input_audio_buffer.commit'}));
  }

  function openSocket(secret) {
    var ws;
    try { ws = new WebSocket(SOCKET_URL, ['realtime', 'openai-insecure-api-key.' + secret]); }
    catch (e) {
      if (e && (e.name === 'SecurityError' || /may not connect/.test(String(e.message)))) {
        return close(ACCESS_DENIED);
      }
      return close('Could not open the OpenAI connection');
    }
    s.socket = ws;
    ws.onopen = function() {
      if (s.socket !== ws) return;
      ws.send(JSON.stringify({
        type: 'session.update',
        session: {type: 'transcription', audio: {input: {
          format: {type: 'audio/pcm', rate: OPENAI_RATE},
          transcription: {model: options.model()},
          turn_detection: null
        }}}
      }));
    };
    ws.onmessage = function(e) {
      if (s.socket !== ws) return;
      var event;
      try { event = JSON.parse(e.data); } catch (err) { return; }
      var type = event.type;
      if (type === 'session.updated' || type === 'transcription_session.updated') {
        s.live = true;
        s.backlog.forEach(addAudio);
        s.backlog = [];
        s.backlogSize = 0;
        commitIfReady();
      } else if (type === 'conversation.item.input_audio_transcription.delta' && event.delta) {
        emit('delta', event.delta);
      } else if (type === 'input_audio_buffer.committed' && s.committed && event.item_id) {
        s.commitId = event.item_id;
        if (s.earlyId === s.commitId) close();
      } else if (type === 'conversation.item.input_audio_transcription.completed' && s.committed && event.item_id) {
        if (s.commitId === event.item_id) close();
        else if (!s.commitId) s.earlyId = event.item_id;
      } else if (type === 'error' || type === 'conversation.item.input_audio_transcription.failed') {
        close('OpenAI could not transcribe this recording');
      }
    };
    ws.onclose = function() {
      if (s.socket === ws) close('The OpenAI connection closed');
    };
  }

  function connect() {
    if (s.closed) return;
    var key = options.key();
    if (!key) return close('Add an OpenAI API key in the Pebble app settings');
    var xhr = new XMLHttpRequest();
    xhr.open('POST', SECRET_URL);
    xhr.setRequestHeader('Authorization', 'Bearer ' + key);
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.timeout = 15000;
    xhr.onload = function() {
      if (s.closed) return;
      var data;
      try { data = JSON.parse(xhr.responseText); } catch (e) { /* invalid response */ }
      if (xhr.status >= 200 && xhr.status < 300 && data && data.value) return openSocket(data.value);
      close(xhr.status === 401 ? 'OpenAI did not accept the API key' :
        'OpenAI session request failed (HTTP ' + xhr.status + ')');
    };
    xhr.onerror = function() {
      close(xhr._notAllowed ? ACCESS_DENIED : 'Could not reach OpenAI');
    };
    xhr.ontimeout = function() { close('OpenAI session request timed out'); };
    xhr.send(JSON.stringify({
      session: {type: 'transcription', audio: {input: {transcription: {model: options.model()}}}}
    }));
  }

  function write(data) {
    if (s.closed || s.stopped) return;
    var bytes = resample(s, toBytes(data));
    if (!bytes.length) return;
    if (s.live) return addAudio(bytes);
    s.backlog.push(bytes);
    s.backlogSize += bytes.length;
    if (s.backlogSize > BACKLOG_LIMIT) close('OpenAI took too long to start');
  }

  function stop() {
    if (s.closed || s.stopped) return;
    s.stopped = true;
    s.timer = setTimeout(function() { close('No completion from OpenAI'); }, FINISH_MS);
    commitIfReady();
  }

  connect();
  return {write: write, stop: stop, cancel: function() { close(null, true); }};
}

module.exports = {start: start};
