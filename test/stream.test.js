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
  require(file).init(Object.assign({onEvent: function(kind, text) {
    assert.equal(arguments.length, 2);
    world.events.push([kind, text]);
  }}, options.voice));
  world.fire = function(name, e) { world.listeners[name](e); };
  world.reason = function(id, why, starts) {
    world.fire('appmessage', {payload: {LIVE_VOICE_STREAM: id, LIVE_VOICE_END: why, LIVE_VOICE_INDEX: starts || 1}});
  };
  world.start = function() {
    world.fire('audiostreamstart', {sampleRate: 16000});
    world.fire('audiostream', {data: world.pcm(1600)});
    return world.goLive();
  };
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

function commit(socket) {
  socket.event({type: 'input_audio_buffer.committed', item_id: 'i'});
}
function completed(socket, id) {
  socket.event({type: 'conversation.item.input_audio_transcription.completed',
    item_id: id || 'i', transcript: 'not used'});
}
function finish(socket) {
  commit(socket);
  completed(socket);
}

test('native audio stop alone never commits; finish delivers the last delta once', function(t) {
  var w = setup(t);
  var socket = w.start();
  assert.match(w.xhrs[0].url, /realtime\/client_secrets$/);
  assert.equal(socket.protocols[1], 'openai-insecure-api-key.ek_123');
  assert.equal(socket.out[0].session.audio.input.format.rate, 24000);
  assert.ok(Math.abs(Buffer.from(socket.out[1].audio, 'base64').length / 2 - 2400) <= 1);
  socket.event(delta('i', 'first'));
  w.fire('audiostreamstop');
  assert.equal(socket.out.at(-1).type, 'input_audio_buffer.append');
  w.reason(1, 'finish');
  w.reason(1, 'finish');
  assert.equal(socket.out.filter(p => p.type === 'input_audio_buffer.commit').length, 1);
  socket.event(delta('i', ' last'));
  finish(socket);
  assert.ok(socket.closed);
  w.reason(1, 'finish');
  assert.deepEqual(w.events, [
    ['started', undefined], ['text', 'first'], ['text', ' last'], ['completed', undefined]
  ]);
});

test('reason before audio stop never cuts off the tail or accepts a different item', function(t) {
  var w = setup(t);
  var socket = w.start();
  w.reason(1, 'finish');
  w.fire('audiostream', {data: w.pcm(160)});
  assert.equal(socket.out.at(-1).type, 'input_audio_buffer.append');
  w.fire('audiostreamstop');
  commit(socket);
  completed(socket, 'unrelated');
  assert.ok(!socket.closed);
  socket.event(delta('i', 'tail'));
  completed(socket);
  assert.deepEqual(w.events.slice(1), [['text', 'tail'], ['completed', undefined]]);
});

test('two notifications use one connection, one public start and one commit', function(t) {
  var w = setup(t), socket = w.start();
  socket.event(delta('i', 'before'));
  for (var i = 0; i < 2; i++) {
    w.fire('audiostreamstop');
    w.tick(20000);
    assert.ok(!socket.closed);
    w.fire('audiostreamstart', {sampleRate: 16000});
    w.fire('audiostream', {data: w.pcm(1600)});
  }
  assert.equal(w.xhrs.length, 1);
  assert.equal(socket.out.filter(p => p.type === 'input_audio_buffer.append').length, 3);
  w.fire('audiostreamstop');
  w.reason(1, 'finish', 3);
  socket.event(delta('i', ' after'));
  finish(socket);
  assert.equal(socket.out.filter(p => p.type === 'input_audio_buffer.commit').length, 1);
  assert.deepEqual(w.events, [
    ['started', undefined], ['text', 'before'], ['text', ' after'], ['completed', undefined]
  ]);
  assert.deepEqual(w.sent.map(p => [p.LIVE_VOICE_EVENT, p.LIVE_VOICE_TEXT]), w.events);
});

test('finish cannot mistake an earlier stop for the end of resumed audio', function(t) {
  var w = setup(t), socket = w.start();
  w.fire('audiostreamstop');
  w.reason(1, 'finish', 2);
  assert.equal(socket.out.at(-1).type, 'input_audio_buffer.append');
  w.fire('audiostreamstart', {});
  w.fire('audiostream', {data: w.pcm(320)});
  w.fire('audiostreamstop');
  assert.equal(socket.out.at(-1).type, 'input_audio_buffer.commit');
  finish(socket);
  assert.equal(w.events.at(-1)[0], 'completed');
});

test('cancel shuts down immediately but acknowledges only after native stop', function(t) {
  var w = setup(t), old = w.start();
  w.reason(1, 'cancel');
  assert.ok(old.closed);
  old.event(delta('i', 'discarded'));
  w.fire('audiostream', {data: w.pcm(320)});
  assert.equal(w.events.length, 1);
  w.fire('audiostreamstop');
  assert.deepEqual(w.events.at(-1), ['cancelled', undefined]);
  var fresh = w.start();
  w.reason(1, 'cancel');
  finish(old);
  fresh.event(delta('i', 'new'));
  w.fire('audiostreamstop');
  w.reason(2, 'finish');
  finish(fresh);
  assert.deepEqual(w.events.map(e => e[0]), ['started','cancelled','started','text','completed']);
  assert.equal(w.events[3][1], 'new');
});

test('Back while draining cancels the pending commit, not the next invocation', function(t) {
  var w = setup(t), socket = w.start();
  w.fire('audiostreamstop');
  w.reason(1, 'finish');
  w.reason(1, 'cancel');
  w.reason(1, 'finish');
  finish(socket);
  assert.ok(socket.closed);
  assert.deepEqual(w.events.map(e=>e[0]), ['started','cancelled']);
});

test('cancelling during authentication ignores the late secret response', function(t) {
  var w = setup(t);
  w.fire('audiostreamstart', {});
  w.fire('audiostreamstop');
  w.reason(1, 'cancel');
  w.xhrs[0].respond(200, {value: 'too-late'});
  assert.equal(w.sockets.length, 0);
  assert.deepEqual(w.events.map(e=>e[0]), ['started','cancelled']);
});

test('audio stop while connecting, then early completion and empty transcript', function(t) {
  var w = setup(t);
  w.fire('audiostreamstart', {});
  w.fire('audiostream', {data: w.pcm(1600)});
  w.fire('audiostreamstop');
  w.reason(1, 'finish');
  var socket = w.goLive();
  assert.equal(socket.out.at(-1).type, 'input_audio_buffer.commit');
  completed(socket);
  assert.equal(w.events.length, 1);
  commit(socket);
  assert.deepEqual(w.events.at(-1), ['completed', undefined]);
});

test('a stalled provider times out once, never silently completes', function(t) {
  var w = setup(t), a = w.start();
  w.fire('audiostreamstop');
  w.reason(1, 'finish');
  w.tick(18001);
  assert.ok(a.closed);
  finish(a);
  assert.deepEqual(w.events.map(e => e[0]), ['started', 'error']);
});

test('missing native stop and abandoned session both release the provider', function(t) {
  var w = setup(t), a = w.start();
  w.reason(1, 'cancel');
  w.tick(5001);
  assert.ok(a.closed);
  assert.equal(w.events.at(-1)[0], 'error');
  var b = w.start();
  w.fire('audiostreamstop');
  w.tick(630001);
  assert.ok(b.closed);
  assert.deepEqual(w.events.map(e => e[0]), ['started','error','started','error']);
});

test('a host can supply its own settings; unrelated app messages do nothing', function(t) {
  var w = setup(t, {key: false, voice: {
    key: function() { return 'test'; }, model: function() { return 'test-model'; }
  }});
  w.fire('appmessage', {payload: {CMD: 1}});
  assert.equal(w.xhrs.length, 0);
  var socket = w.start();
  assert.equal(socket.out[0].session.audio.input.transcription.model, 'test-model');
  w.fire('appmessage', {payload: {STREAM: 1, END: 'finished'}});
  w.reason(1, 'error');
  w.fire('audiostreamstop');
  finish(socket);
  assert.equal(w.events.at(-1)[0], 'error');
});

test('no key reports a single actionable error', function(t) {
  var w = setup(t, {key: false});
  w.fire('audiostreamstart', {});
  w.fire('audiostreamstop');
  assert.equal(w.xhrs.length, 0);
  assert.deepEqual(w.events.map(e => e[0]), ['started', 'error']);
  assert.match(w.events.at(-1)[1], /API key/);
});

for (const failure of ['HTTP permission', 'socket permission', 'offline']) {
  test(failure + ' produces one immediate error and no retry', function(t) {
    var w = setup(t);
    w.fire('audiostreamstart', {});
    if (failure === 'socket permission') {
      w.denySocket = true;
      w.xhrs[0].respond(200, {value: 'ek_123'});
    } else {
      w.xhrs[0]._notAllowed = failure === 'HTTP permission';
      w.xhrs[0].onerror();
    }
    assert.deepEqual(w.events.map(e => e[0]), ['started', 'error']);
    assert.match(w.events[1][1], failure === 'offline' ? /Could not reach/ : /Allow api.openai.com/);
    assert.equal(w.sent[1].LIVE_VOICE_TEXT, w.events[1][1]);
    w.fire('audiostreamstop');
    w.tick(30000);
    assert.equal(w.xhrs.length, 1);
    assert.equal(w.events.length, 2);
    assert.deepEqual(w.sent.map(p => p.LIVE_VOICE_EVENT), ['started', 'error']);
  });
}

test('radio retries do not replay callbacks; UTF-8 text is never split inside a character', function(t) {
  var w = setup(t);
  var socket = w.start();
  w.ack = false;
  var text = 'café 😀 '.repeat(80);
  socket.event(delta('i', text));
  w.reason(1, 'finish');
  w.fire('audiostreamstop');
  finish(socket);
  assert.equal(w.events.at(-1)[0], 'completed');
  w.pending.nack();
  w.tick(400);
  w.ack = true;
  w.pending.ok();
  assert.deepEqual(w.sent[1], w.sent[2]);
  var pieces = w.sent.slice(2, -1);
  pieces.forEach(p => assert.ok(Buffer.byteLength(p.LIVE_VOICE_TEXT) <= 360));
  assert.equal(pieces.map(p => p.LIVE_VOICE_TEXT).join(''), text);
  assert.equal(w.events.length, pieces.length + 2);
  assert.equal(w.sent.at(-1).LIVE_VOICE_EVENT, 'completed');
});
