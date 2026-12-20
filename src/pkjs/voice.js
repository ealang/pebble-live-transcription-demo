// Live voice: bridge Pebble AppMessage and the transcription provider.
var realtime = require('./realtime_transcription');
var KEY_KEY = 'tsd_openai_key';
var MODEL_KEY = 'tsd_openai_model';
var DEFAULT_MODEL = 'gpt-live-transcribe';
var run = null;
var queue = [];
var sending = false;

function hasKey() { return !!localStorage.getItem(KEY_KEY); }

function pump() {
  if (sending || !queue.length) return;
  var message = queue[0];
  sending = true;
  function next() {
    if (queue[0] === message) queue.shift();
    sending = false;
    pump();
  }
  Pebble.sendAppMessage(message.payload, next, function() {
    if (queue[0] !== message || ++message.attempts >= 6) return next();
    setTimeout(function() { sending = false; pump(); }, 350);
  });
}

function emit(id, kind, text, index, bytes) {
  var p = {LIVE_VOICE_SESSION: id};
  if (kind === 'delta') p.LIVE_VOICE_TEXT = text;
  else if (kind === 'error') p.LIVE_VOICE_ERROR = text;
  else if (kind === 'hint') p.LIVE_VOICE_HINT = text;
  else if (kind === 'final_chunk') {
    p.LIVE_VOICE_TEXT = text;
    p.LIVE_VOICE_FINAL_INDEX = index;
    if (!index) p.LIVE_VOICE_FINAL_BYTES = bytes;
  } else if (kind === 'final_done') p.LIVE_VOICE_FINAL_COUNT = index;
  queue.push({payload: p, attempts: 0});
  pump();
}

function sendReady() {
  Pebble.sendAppMessage({LIVE_VOICE_READY: 1}, function() {}, function() {});
}

function init(options) {
  options = options || {};
  var transport = realtime.create({
    retryPermission: true,
    keepFinal: false,
    key: options.key || function() { return localStorage.getItem(KEY_KEY); },
    model: options.model || function() { return localStorage.getItem(MODEL_KEY) || DEFAULT_MODEL; },
    emit: emit
  });
  Pebble.addEventListener('ready', sendReady);
  transport.init();
  Pebble.addEventListener('appmessage', function(event) {
    var p = (event && event.payload) || {};
    if (typeof p.LIVE_VOICE_SESSION !== 'number') return;
    if (p.LIVE_VOICE_CMD === 1) {
      if (run !== p.LIVE_VOICE_SESSION) queue = [];
      run = p.LIVE_VOICE_SESSION;
      transport.begin(run);
    } else if (p.LIVE_VOICE_CMD === 2) {
      transport.stop(p.LIVE_VOICE_SESSION);
    } else if (p.LIVE_VOICE_CMD === 3) {
      if (run === p.LIVE_VOICE_SESSION) queue = [];
      transport.cancel(p.LIVE_VOICE_SESSION);
    }
  });
}

module.exports = {KEY_KEY: KEY_KEY, MODEL_KEY: MODEL_KEY, DEFAULT_MODEL: DEFAULT_MODEL,
  hasKey: hasKey, init: init, sendReady: sendReady};
