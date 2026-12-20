var Clay = require('@rebble/clay');
var clayConfig = require('./config.json');
var voice = require('./voice');

// Events are handled here rather than by Clay: the key goes to its own
// storage, and nothing on the page is sent to the watch.
var clay = new Clay(clayConfig, configurePage, {autoHandleEvents: false});

// Runs inside the settings page (Clay passes it as source, so it must not
// use anything from this file). The button closes the page with an action
// instead of settings.
function configurePage() {
  var clayConfig = this;
  clayConfig.on(clayConfig.EVENTS.AFTER_BUILD, function() {
    var forget = clayConfig.getItemById('FORGET_KEY');
    if (forget) {
      forget.on('click', function() {
        location.href = (window.returnTo || 'pebblejs://close#') +
          encodeURIComponent(JSON.stringify({DEMO_ACTION: 'forget'}));
      });
    }
  });
}

// The page's config with what depends on what is stored here: the key field
// says whether a key is saved without ever containing it.
function pageConfig() {
  var config = JSON.parse(JSON.stringify(clayConfig));
  var saved = voice.hasKey();
  config.forEach(function(part) {
    if (!part.items) return;
    part.items = part.items.filter(function(item) { return saved || item.id !== 'FORGET_KEY'; });
    part.items.forEach(function(item) {
      if (item.messageKey === 'OPENAI_KEY') item.attributes.placeholder = saved ? 'saved - leave blank to keep' : 'not set';
    });
  });
  return config;
}

Pebble.addEventListener('showConfiguration', function() {
  clay.config = pageConfig();
  Pebble.openURL(clay.generateUrl());
});

Pebble.addEventListener('webviewclosed', function(e) {
  if (!e || !e.response) return;
  var action = null;
  try {
    action = JSON.parse(e.response.match(/^\{/) ? e.response : decodeURIComponent(e.response)).DEMO_ACTION;
  } catch (err) {
    // Not ours; Clay reads it below.
  }
  if (action === 'forget') {
    localStorage.removeItem(voice.KEY_KEY);
    return;
  }
  // The second argument asks for the raw, name-keyed values.
  var settings = clay.getSettings(e.response, false);
  function value(name) {
    var v = settings[name] && settings[name].value;
    return typeof v === 'string' ? v.trim() : '';
  }
  // A blank key field keeps the saved key.
  if (value('OPENAI_KEY')) localStorage.setItem(voice.KEY_KEY, value('OPENAI_KEY'));
  if (value('OPENAI_MODEL')) localStorage.setItem(voice.MODEL_KEY, value('OPENAI_MODEL'));
  else localStorage.removeItem(voice.MODEL_KEY);
  // Clay keeps what was typed to fill the page in next time; the key must
  // not be written back into a page.
  try {
    var stored = JSON.parse(localStorage.getItem('clay-settings')) || {};
    stored.OPENAI_KEY = '';
    localStorage.setItem('clay-settings', JSON.stringify(stored));
  } catch (err) {
    localStorage.removeItem('clay-settings');
  }
  voice.sendReady();
});

voice.init();
