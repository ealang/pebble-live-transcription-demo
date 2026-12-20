// Shared OpenAI Realtime transport. The host encodes the watch messages and
// decides what to do after the watch has accepted the final transcript.
var SECRET_URL = 'https://api.openai.com/v1/realtime/client_secrets';
var SOCKET_URL = 'wss://api.openai.com/v1/realtime?intent=transcription';
var OPENAI_RATE = 24000;
var BACKLOG_LIMIT = 30 * OPENAI_RATE * 2;
var FINISH_MS = 18000;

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
  return {text: text.slice(0, end), bytes: bytes};
}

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

function create(options) {
  var current = null, ready = null;
  var chunkBytes = options.chunkBytes || 180;
  function newRun() {
    return {
      id: null, socket: null, live: false, active: false, ended: false,
      stopping: false, committed: false, sentAudio: false, failed: false,
      commitId: null, earlyFinal: null, completed: false,
      sampleRate: 16000, position: 0, last: 0, backlog: [], backlogSize: 0,
      delta: '', deltaTimer: null, timer: null, permissionTimer: null, permissionTries: 0
    };
  }

  function emit(s, name, text, index, bytes) {
    if (s === current && s.id !== null) options.emit(s.id, name, text, index, bytes);
  }

  function close(s) {
    clearTimeout(s.deltaTimer);
    clearTimeout(s.timer);
    clearTimeout(s.permissionTimer);
    s.backlog = [];
    var ws = s.socket;
    s.socket = null;
    if (ws) {
      try { ws.close(); } catch (e) { /* already closed */ }
    }
  }

  function fail(s, why) {
    if (s !== current || s.failed) return;
    s.failed = true;
    s.error = why;
    close(s);
    emit(s, 'error', why);
  }

  function flushDeltas(s) {
    s.deltaTimer = null;
    if (s !== current || s.stopping || s.failed) return;
    while (s.delta) {
      var part = fit(s.delta, chunkBytes).text;
      emit(s, 'delta', part);
      s.delta = s.delta.slice(part.length);
    }
  }

  function complete(s, text) {
    var final = (text || '').trim();
    if (options.maxChars) {
      final = final.slice(0, options.maxChars).replace(/[\uD800-\uDBFF]$/, '');
    }
    var size = fit(final, 16383);
    if (size.text !== final) return fail(s, 'Final transcript is too long');
    s.completed = true;
    if (options.keepFinal !== false) ready = {id: s.id, text: final};
    s.earlyFinal = null;
    close(s);
    var rest = final, count = 0;
    while (rest) {
      var part = fit(rest, chunkBytes).text;
      emit(s, 'final_chunk', part, count++, size.bytes);
      rest = rest.slice(part.length);
    }
    emit(s, 'final_done', null, count);
  }

  function addAudio(s, bytes) {
    if (!bytes.length || !s.socket) return;
    s.sentAudio = true;
    s.socket.send(JSON.stringify({type: 'input_audio_buffer.append', audio: base64(bytes)}));
  }

  function commitIfReady(s) {
    // STOP may arrive on either side of audiostreamstop. Do not commit early.
    if (s !== current || s.failed || s.committed || !s.stopping || !s.ended || !s.live) return;
    if (!s.sentAudio) return fail(s, 'No microphone audio reached the phone');
    s.committed = true;
    s.socket.send(JSON.stringify({type: 'input_audio_buffer.commit'}));
  }

  function permissionDenied(s) {
    if (s !== current || s.failed) return;
    if (!options.retryPermission || ++s.permissionTries > 150) {
      fail(s, 'Allow network access in the Pebble app');
      return;
    }
    if (s.permissionTries === 1) emit(s, 'hint', 'Allow api.openai.com in the Pebble app');
    s.permissionTimer = setTimeout(function() { connect(s); }, 2000);
  }

  function openSocket(s, secret) {
    var ws;
    try { ws = new WebSocket(SOCKET_URL, ['realtime', 'openai-insecure-api-key.' + secret]); }
    catch (e) {
      if (e && (e.name === 'SecurityError' || /may not connect/.test(String(e.message)))) {
        return permissionDenied(s);
      }
      return fail(s, 'Could not open the OpenAI connection');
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
        if (s.permissionTries) emit(s, 'hint', '');
        s.permissionTries = 0;
        s.backlog.forEach(function(bytes) { addAudio(s, bytes); });
        s.backlog = [];
        s.backlogSize = 0;
        commitIfReady(s);
      } else if (type === 'conversation.item.input_audio_transcription.delta' && !s.stopping && event.delta) {
        s.delta += event.delta;
        if (!s.deltaTimer) s.deltaTimer = setTimeout(function() { flushDeltas(s); }, 100);
      } else if (type === 'input_audio_buffer.committed' && s.committed && event.item_id) {
        s.commitId = event.item_id;
        if (s.earlyFinal && s.earlyFinal.item_id === s.commitId) complete(s, s.earlyFinal.transcript);
      } else if (type === 'conversation.item.input_audio_transcription.completed' && s.committed && event.item_id) {
        if (s.commitId === event.item_id) complete(s, event.transcript);
        else if (!s.commitId) s.earlyFinal = event;
      } else if (type === 'error' || type === 'conversation.item.input_audio_transcription.failed') {
        fail(s, 'OpenAI could not transcribe this recording');
      }
    };
    ws.onclose = function() {
      if (s.socket === ws) fail(s, 'The OpenAI connection closed');
    };
  }

  function connect(s) {
    var key = options.key();
    if (!key) return fail(s, 'Add an OpenAI API key in the Pebble app settings');
    var xhr = new XMLHttpRequest();
    xhr.open('POST', SECRET_URL);
    xhr.setRequestHeader('Authorization', 'Bearer ' + key);
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.timeout = 15000;
    xhr.onload = function() {
      if (s !== current || s.failed) return;
      var data;
      try { data = JSON.parse(xhr.responseText); } catch (e) { /* invalid response */ }
      if (xhr.status >= 200 && xhr.status < 300 && data && data.value) return openSocket(s, data.value);
      fail(s, xhr.status === 401 ? 'OpenAI did not accept the API key' :
        'OpenAI session request failed (HTTP ' + xhr.status + ')');
    };
    xhr.onerror = function() {
      if (xhr._notAllowed) permissionDenied(s);
      else fail(s, 'Could not reach OpenAI');
    };
    xhr.ontimeout = function() { fail(s, 'OpenAI session request timed out'); };
    xhr.send(JSON.stringify({
      session: {type: 'transcription', audio: {input: {transcription: {model: options.model()}}}}
    }));
  }

  function begin(id) {
    if (current && current.id === id) return;
    if (!current || current.id !== null) {
      if (current) close(current);
      current = newRun();
    }
    current.id = id;
    if (current.failed) emit(current, 'error', current.error);
    else connect(current);
  }

  function stop(id) {
    var s = current;
    if (!s || s.id !== id || s.failed || s.stopping) return;
    s.stopping = true;
    s.timer = setTimeout(function() { fail(s, s.ended ?
      'No final transcript from OpenAI' : 'The microphone stream did not finish'); }, FINISH_MS);
    commitIfReady(s);
  }

  function cancel(id) {
    if (ready && ready.id === id) ready = null;
    if (!current || current.id !== id) return;
    close(current);
    current = null;
  }

  function takeFinal(id) {
    if (!ready || ready.id !== id) return null;
    var text = ready.text;
    cancel(id);
    return text;
  }

  function init() {
    Pebble.addEventListener('audiostreamstart', function(e) {
      if (!current) current = newRun();
      // A new stream can arrive before the watch's begin command, including
      // immediately after a completed or failed run.
      if (current.failed || current.completed) {
        close(current);
        current = newRun();
      }
      if (current.stopping && current.ended) return;
      current.active = true;
      current.ended = false;
      current.sampleRate = (e && e.sampleRate) || 16000;
    });
    Pebble.addEventListener('audiostream', function(e) {
      var s = current;
      if (!s || !s.active || s.failed || s.committed) return;
      var bytes = resample(s, toBytes(e && e.data));
      if (!bytes.length) return;
      if (s.live) return addAudio(s, bytes);
      s.backlog.push(bytes);
      s.backlogSize += bytes.length;
      if (s.backlogSize > BACKLOG_LIMIT) fail(s, 'OpenAI took too long to start');
    });
    Pebble.addEventListener('audiostreamstop', function() {
      if (!current) return;
      current.active = false;
      current.ended = true;
      commitIfReady(current);
    });
  }

  return {init: init, begin: begin, stop: stop, cancel: cancel, takeFinal: takeFinal};
}

module.exports = {create: create};
