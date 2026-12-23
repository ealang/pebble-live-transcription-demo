// Runs the phone side against stand-ins for the Pebble app, the network and
// OpenAI:  node --test
var test = require('node:test');
var assert = require('node:assert');
var path = require('node:path');

function setup(t, options) {
  options = options || {};
  t.mock.timers.enable({apis: ['setTimeout']});
  var world = {sent: [], xhrs: [], sockets: [], listeners: {}, store: {}, ack: true, denySocket: false};
  if (options.key !== false) world.store.tsd_openai_key = 'sk-test';
  global.localStorage = {
    getItem: function(k) { return k in world.store ? world.store[k] : null; },
    setItem: function(k, v) { world.store[k] = String(v); },
    removeItem: function(k) { delete world.store[k]; }
  };
  global.Pebble = {
    addEventListener: function(name, fn) { world.listeners[name] = fn; },
    sendAppMessage: function(message, ok, nack) {
      world.sent.push(message);
      world.pending = {ok: ok, nack: nack};
      if (world.ack) ok();
    }
  };
  global.XMLHttpRequest = function() {
    var xhr = this;
    xhr.headers = {};
    xhr.open = function(method, url) { xhr.method = method; xhr.url = url; };
    xhr.setRequestHeader = function(k, v) { xhr.headers[k] = v; };
    xhr.send = function(body) { xhr.body = body; world.xhrs.push(xhr); };
    xhr.respond = function(status, body) { xhr.status = status; xhr.responseText = JSON.stringify(body); xhr.onload(); };
  };
  global.WebSocket = function(url, protocols) {
    if (world.denySocket) {
      var e = new Error('PebbleKit JS app may not connect to ' + url);
      e.name = 'SecurityError';
      throw e;
    }
    var socket = this;
    socket.url = url; socket.protocols = protocols; socket.out = []; socket.closed = false;
    socket.send = function(text) { socket.out.push(JSON.parse(text)); };
    socket.close = function() { socket.closed = true; };
    socket.event = function(event) { socket.onmessage({data: JSON.stringify(event)}); };
    world.sockets.push(socket);
  };
  var file = path.join(__dirname, '../src/pkjs/voice.js');
  delete require.cache[require.resolve(file)];
  world.events = [];
  require(file).init(Object.assign({onEvent: function(kind, text, id) {
    world.events.push([kind, text, id]);
  }}, options.voice));
  world.fire = function(name, e) { world.listeners[name](e); };
  world.cmd = function(cmd, id) { world.fire('appmessage', {payload: {LIVE_VOICE_CMD: cmd, LIVE_VOICE_SESSION: id}}); };
  world.tick = function(ms) { t.mock.timers.tick(ms); };
  world.pcm = function(samples) {   // base64 pcm16le, as the Pebble app delivers it
    var bytes = Buffer.alloc(samples * 2);
    for (var i = 0; i < samples; i++) bytes.writeInt16LE(Math.round(8000 * Math.sin(i / 5)), 2 * i);
    return bytes.toString('base64');
  };
  world.goLive = function() {
    world.xhrs[world.xhrs.length - 1].respond(200, {value: 'ek_123'});
    var socket = world.sockets[world.sockets.length - 1];
    socket.onopen();
    socket.event({type: 'session.updated'});
    return socket;
  };
  return world;
}

function delta(item, text) {
  return {type: 'conversation.item.input_audio_transcription.delta', item_id: item, delta: text};
}

test('no key: the watch is told where to add one', function(t) {
  var w = setup(t, {key: false});
  w.cmd(1, 7);
  assert.equal(w.xhrs.length, 0);
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0].LIVE_VOICE_SESSION, 7);
  assert.match(w.sent[0].LIVE_VOICE_ERROR, /API key/);
});

function drain(w, socket, id) {
  w.cmd(2, id);
  assert.equal(socket.out.at(-1).type, 'input_audio_buffer.append');
  w.fire('audiostream', {data: w.pcm(160)});
  w.fire('audiostreamstop');
  assert.equal(socket.out.at(-1).type, 'input_audio_buffer.commit');
  assert.equal(socket.closed, false);
}

test('stop drains trailing audio, waits for the committed item, and ignores the replacement transcript', function(t) {
  var w = setup(t);
  w.fire('audiostreamstart', {sampleRate: 16000});
  w.fire('audiostream', {data: w.pcm(1600)});
  assert.equal(w.xhrs.length, 0);
  w.cmd(1, 1);
  assert.match(w.xhrs[0].url, /realtime\/client_secrets$/);
  var socket = w.goLive();
  assert.equal(socket.protocols[1], 'openai-insecure-api-key.ek_123');
  assert.equal(socket.out[0].session.audio.input.format.rate, 24000);
  assert.ok(Math.abs(Buffer.from(socket.out[1].audio, 'base64').length / 2 - 2400) <= 1);
  socket.event(delta('item', 'Live guess'));
  w.tick(110);
  assert.deepEqual(w.sent[0], {LIVE_VOICE_SESSION: 1, LIVE_VOICE_TEXT: 'Live guess', LIVE_VOICE_INDEX: 0});
  socket.event(delta('item', ' plus'));
  drain(w, socket, 1);
  socket.event({type: 'input_audio_buffer.committed', item_id: 'item'});
  socket.event({type: 'conversation.item.input_audio_transcription.completed', item_id: 'stale', transcript: 'ignore me'});
  assert.equal(w.sent.length, 1);
  socket.event(delta('item', ' the tail'));
  socket.event({type: 'conversation.item.input_audio_transcription.completed', item_id: 'item', transcript: 'Final words including the tail.'});
  assert.deepEqual(w.sent.slice(1), [
    {LIVE_VOICE_SESSION: 1, LIVE_VOICE_TEXT: ' plus the tail', LIVE_VOICE_INDEX: 1},
    {LIVE_VOICE_SESSION: 1, LIVE_VOICE_COUNT: 2}
  ]);
  assert.deepEqual(w.events, [
    ['started', undefined, 1], ['text', 'Live guess', 1],
    ['text', ' plus the tail', 1], ['finished', undefined, 1]
  ]);
  assert.equal(socket.closed, true);
});

test('the stop event and even a completion may arrive before their acknowledgements', function(t) {
  var w = setup(t);
  w.cmd(1, 3);
  w.fire('audiostreamstart', {});
  var socket = w.goLive();
  w.fire('audiostream', {data: w.pcm(200)});
  w.fire('audiostreamstop');
  assert.equal(socket.out.at(-1).type, 'input_audio_buffer.append');
  w.cmd(2, 3);
  assert.equal(socket.out.at(-1).type, 'input_audio_buffer.commit');
  socket.event({type: 'conversation.item.input_audio_transcription.completed', item_id: 'item', transcript: ''});
  assert.equal(w.sent.length, 0);
  socket.event({type: 'input_audio_buffer.committed', item_id: 'item'});
  assert.deepEqual(w.sent.at(-1), {LIVE_VOICE_SESSION: 3, LIVE_VOICE_COUNT: 0});
});

test('missing microphone stop never commits and cannot return a partial transcript', function(t) {
  var w = setup(t);
  w.cmd(1, 4);
  w.fire('audiostreamstart', {});
  var socket = w.goLive();
  w.fire('audiostream', {data: w.pcm(200)});
  w.cmd(2, 4);
  w.tick(18100);
  assert.equal(socket.out.at(-1).type, 'input_audio_buffer.append');
  assert.match(w.sent.at(-1).LIVE_VOICE_ERROR, /did not finish/);
  assert.equal(socket.closed, true);
});

test('cancelling while finishing discards late completion and a new run is independent', function(t) {
  var w = setup(t);
  w.cmd(1, 7);
  w.fire('audiostreamstart', {});
  var socket = w.goLive();
  w.fire('audiostream', {data: w.pcm(200)});
  drain(w, socket, 7);
  w.cmd(3, 7);
  w.cmd(1, 8);
  socket.event({type: 'input_audio_buffer.committed', item_id: 'old'});
  socket.event({type: 'conversation.item.input_audio_transcription.completed', item_id: 'old', transcript: 'old'});
  assert.equal(w.sent.length, 0);
  assert.equal(socket.closed, true);
  assert.equal(w.xhrs.length, 2);
});

test('network permission can be granted while the demo is open', function(t) {
  var w = setup(t);
  w.cmd(1, 2);
  w.xhrs[0]._notAllowed = true;
  w.xhrs[0].onerror();
  assert.match(w.sent[0].LIVE_VOICE_HINT, /api\.openai\.com/);
  w.tick(2000);
  w.goLive();
  assert.equal(w.sent.at(-1).LIVE_VOICE_HINT, '');
});

test('UTF-8 fragments retry without repeating callbacks, followed by the count', function(t) {
  var w = setup(t);
  w.cmd(1, 1);
  w.fire('audiostreamstart', {});
  var socket = w.goLive();
  w.fire('audiostream', {data: w.pcm(200)});
  drain(w, socket, 1);
  w.ack = false;
  var text = 'café 😀 '.repeat(60).trim();
  socket.event(delta('i', text));
  socket.event({type: 'input_audio_buffer.committed', item_id: 'i'});
  socket.event({type: 'conversation.item.input_audio_transcription.completed', item_id: 'i', transcript: text});
  assert.equal(w.sent.length, 1);
  w.pending.nack();
  w.tick(400);
  w.ack = true;
  w.pending.ok();
  assert.deepEqual(w.sent[0], w.sent[1]);
  var pieces = w.sent.slice(1, -1);
  assert.equal(w.sent.at(-1).LIVE_VOICE_COUNT, pieces.length);
  assert.equal(pieces.map(function(p) {return p.LIVE_VOICE_TEXT;}).join(''), text);
  pieces.forEach(function(p, i) {
    assert.equal(p.LIVE_VOICE_INDEX, i);
    assert.deepEqual(w.events[i + 1], ['text', p.LIVE_VOICE_TEXT, 1]);
    assert.ok(Buffer.byteLength(p.LIVE_VOICE_TEXT) <= 180);
  });
});

test('host commands cannot start or stop voice; a host can supply its own settings', function(t) {
  var w = setup(t, {key: false, voice: {
    key: function() { return 'test'; },
    model: function() { return 'test-model'; }
  }});
  w.fire('ready');
  assert.deepEqual(w.sent, [{LIVE_VOICE_READY: 1}]);
  w.fire('appmessage', {payload: {SESSION: 7, CMD: 1}});
  assert.equal(w.xhrs.length, 0);
  w.cmd(1, 7);
  var socket = w.goLive();
  assert.equal(socket.out[0].session.audio.input.transcription.model, 'test-model');
  w.fire('appmessage', {payload: {SESSION: 7, CMD: 3}});
  assert.equal(socket.closed, false);
  w.cmd(3, 7);
  assert.equal(socket.closed, true);
});

function finish(socket) {
  socket.event({type: 'input_audio_buffer.committed', item_id: 'i'});
  socket.event({type: 'conversation.item.input_audio_transcription.completed', item_id: 'i',
    transcript: 'provider rewrite not used'});
}

test('notification and resume are invisible; stop cannot commit the previous segment', function(t) {
  var w = setup(t);
  w.cmd(1, 31);
  w.cmd(1, 31);
  w.fire('audiostreamstart', {});
  var socket = w.goLive();
  w.fire('audiostream', {data: w.pcm(1600)});
  socket.event(delta('i', 'before'));
  w.fire('audiostreamstop');
  w.tick(1000);
  assert.equal(socket.out.at(-1).type, 'input_audio_buffer.append');
  w.fire('appmessage', {payload: {LIVE_VOICE_SESSION: 31, LIVE_VOICE_CMD: 2, LIVE_VOICE_STREAMS: 2}});
  assert.equal(socket.out.at(-1).type, 'input_audio_buffer.append');
  w.fire('audiostreamstart', {});
  w.fire('audiostream', {data: w.pcm(1600)});
  w.fire('audiostreamstop');
  assert.equal(socket.out.at(-1).type, 'input_audio_buffer.commit');
  socket.event(delta('i', ' after'));
  finish(socket);
  assert.deepEqual(w.events, [
    ['started', undefined, 31], ['text', 'before', 31],
    ['text', ' after', 31], ['finished', undefined, 31]
  ]);
  assert.equal(w.xhrs.length, 1);
  assert.equal(w.sent.at(-1).LIVE_VOICE_COUNT, 2);
});

test('restart supersedes a lost cancel, drains the old mic and discards stale retries', function(t) {
  var w = setup(t);
  w.cmd(1, 31);
  w.fire('audiostreamstart', {});
  var old = w.goLive();
  w.ack = false;
  old.event(delta('old', 'old draft'));
  w.tick(110);
  w.cmd(4, 32);
  w.cmd(4, 32);
  assert.ok(old.closed);
  w.pending.nack();
  w.ack = true;
  var fresh = w.goLive();
  w.fire('audiostream', {data: w.pcm(160)});
  old.event(delta('old', 'late'));
  w.tick(1000);
  assert.equal(fresh.out.length, 1);
  assert.equal(w.sent.length, 1);
  w.fire('audiostreamstop');
  assert.deepEqual(w.sent.at(-1), {LIVE_VOICE_SESSION: 32, LIVE_VOICE_ARMED: 1});
  w.cmd(3, 31);
  w.fire('audiostreamstart', {});
  w.fire('audiostream', {data: w.pcm(1600)});
  drain(w, fresh, 32);
  fresh.event(delta('i', 'fresh'));
  finish(fresh);
  assert.deepEqual(w.events.map(e => e[0]), ['started', 'text', 'cancelled', 'started', 'text', 'finished']);
  assert.deepEqual(w.events.at(-2), ['text', 'fresh', 32]);
  assert.equal(w.sent.at(-1).LIVE_VOICE_COUNT, 1);
});

test('completed unclaimed mic input is not attached to a later invocation', function(t) {
  var w = setup(t);
  w.fire('audiostreamstart', {});
  w.fire('audiostream', {data: w.pcm(1600)});
  w.fire('audiostreamstop');
  w.cmd(1, 12);
  assert.equal(w.goLive().out.length, 1);
});

test('exhausted retries report an error, not a successful partial result', function(t) {
  var w = setup(t);
  w.cmd(1, 9);
  w.fire('audiostreamstart', {});
  var socket = w.goLive();
  w.fire('audiostream', {data: w.pcm(1600)});
  drain(w, socket, 9);
  w.ack = false;
  socket.event(delta('i', 'lost'));
  finish(socket);
  for (var i = 0; i < 6; i++) {
    w.pending.nack();
    w.tick(400);
  }
  assert.ok(w.sent.at(-1).LIVE_VOICE_ERROR);
  assert.deepEqual(w.events.map(e => e[0]), ['started', 'text', 'error']);
  assert.ok(!w.sent.some(p => 'LIVE_VOICE_COUNT' in p));
});

test('Back while draining cancels pending text and completion, even after a failed ACK', function(t) {
  var w = setup(t);
  w.cmd(1, 9);
  w.fire('audiostreamstart', {});
  var socket = w.goLive();
  w.fire('audiostream', {data: w.pcm(1600)});
  drain(w, socket, 9);
  w.ack = false;
  socket.event(delta('i', 'pending'));
  finish(socket);
  w.pending.nack();
  w.cmd(3, 9);
  w.tick(1000);
  assert.equal(w.sent.length, 1);
  assert.deepEqual(w.events.map(e => e[0]), ['started', 'text', 'cancelled']);
});
