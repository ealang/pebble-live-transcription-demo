// One ordered provider stream per recording, even across microphone interruptions.
// Completion is a delimiter, never a second copy of the transcript.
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
  var current = null, micOpen = false;
  var chunkBytes = 180;
  function newRun() {
    return {
      id: null, socket: null, live: false, active: false, ended: false,
      stopping: false, committed: false, sentAudio: false, failed: false,
      commitId: null, earlyId: null, completed: false,
      streams: 0, expected: 0, waiting: false,
      sampleRate: 16000, position: 0, last: 0, backlog: [], backlogSize: 0,
      delta: '', deltaTimer: null, timer: null, permissionTimer: null, permissionTries: 0
    };
  }

  function emit(s, name, text) {
    if (s === current && s.id !== null) options.emit(s.id, name, text);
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
    if (s !== current || s.failed) return;
    while (s.delta) {
      var part = fit(s.delta, chunkBytes).text;
      emit(s, 'delta', part);
      s.delta = s.delta.slice(part.length);
    }
  }

  function complete(s) {
    s.completed = true;
    clearTimeout(s.deltaTimer);
    flushDeltas(s);
    close(s);
    emit(s, 'finished');
  }

  function addAudio(s, bytes) {
    if (!bytes.length || !s.socket) return;
    s.sentAudio = true;
    s.socket.send(JSON.stringify({type: 'input_audio_buffer.append', audio: base64(bytes)}));
  }

  function commitIfReady(s) {
    // STOP may arrive on either side of audiostreamstop. Do not commit early.
    if (s !== current || s.failed || s.committed || !s.stopping || !s.live) return;
    if (!s.ended || s.streams < s.expected) return;
    if (!s.sentAudio) return fail(s, 'No microphone audio reached the phone');
    s.committed = true;
    s.socket.send(JSON.stringify({type: 'input_audio_buffer.commit'}));
  }

  function permissionDenied(s) {
    if (s !== current || s.failed) return;
    if (++s.permissionTries > 150) {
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
      } else if (type === 'conversation.item.input_audio_transcription.delta' && event.delta) {
        s.delta += event.delta;
        if (!s.deltaTimer) s.deltaTimer = setTimeout(function() { flushDeltas(s); }, 100);
      } else if (type === 'input_audio_buffer.committed' && s.committed && event.item_id) {
        s.commitId = event.item_id;
        if (s.earlyId === s.commitId) complete(s);
      } else if (type === 'conversation.item.input_audio_transcription.completed' && s.committed && event.item_id) {
        if (s.commitId === event.item_id) complete(s);
        else if (!s.commitId) s.earlyId = event.item_id;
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

  function begin(id, restart) {
    if (current && current.id === id) return;
    // An ordinary START may arrive after audio. A restart after cancellation
    // must never adopt samples from the old microphone.
    if (restart || !current || current.id !== null) {
      if (current) close(current);
      current = newRun();
    }
    var s = current;
    s.id = id;
    s.waiting = restart && micOpen;
    if (s.failed) return emit(s, 'error', s.error);
    connect(s);
    if (restart && !s.waiting && !s.failed) emit(s, 'armed');
  }

  function stop(id, streams) {
    var s = current;
    if (!s || s.id !== id || s.failed || s.stopping) return;
    s.stopping = true;
    // The stop of an interrupted segment isn't the end of a later resume.
    s.expected = streams || 0;
    s.timer = setTimeout(function() { fail(s, s.ended && s.streams >= s.expected ?
      'No completion from OpenAI' : 'The microphone stream did not finish'); }, FINISH_MS);
    commitIfReady(s);
  }

  function cancel(id) {
    if (!current || current.id !== id) return;
    close(current);
    current = null;
  }

  function init() {
    Pebble.addEventListener('audiostreamstart', function(e) {
      micOpen = true;
      // The next recording may race the ACK for the previous end marker.
      if (!current || current.completed) current = newRun();
      if (current.failed || current.waiting || current.committed) return;
      current.streams++;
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
      micOpen = false;
      if (!current) return;
      if (current.waiting) {
        current.waiting = false;
        emit(current, 'armed');
        return;
      }
      if (current.id === null) {
        // Don't carry an entire unrelated stream into a future invocation.
        close(current);
        current = null;
        return;
      }
      current.active = false;
      current.ended = true;
      commitIfReady(current);
    });
  }

  return {init: init, begin: begin, stop: stop, cancel: cancel};
}

module.exports = {create: create};
