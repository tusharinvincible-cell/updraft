'use strict';

// Settings live in the app's own folder. API keys are encrypted with the
// macOS Keychain through Electron's safeStorage and never leave this Mac
// except to the model service they belong to.

const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  provider: 'anthropic',
  models: { anthropic: 'claude-sonnet-5-5' },
  baseURLs: {},
  mode: 'balanced',
  maxSteps: 60,
  effort: 'medium',
  summonShortcut: 'Alt+Space',
  stopShortcut: 'CommandOrControl+Shift+Escape',
};

class SettingsStore {
  constructor({ dir, safeStorage }) {
    this.file = path.join(dir, 'settings.json');
    this.keysFile = path.join(dir, 'keys.json');
    this.safeStorage = safeStorage;
    fs.mkdirSync(dir, { recursive: true });
  }

  load() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return { ...DEFAULTS, ...saved, models: { ...DEFAULTS.models, ...saved.models }, baseURLs: { ...saved.baseURLs } };
    } catch {
      return { ...DEFAULTS, models: { ...DEFAULTS.models }, baseURLs: {} };
    }
  }

  save(partial) {
    const next = { ...this.load(), ...partial };
    fs.writeFileSync(this.file, JSON.stringify(next, null, 2));
    return next;
  }

  readKeys() {
    try {
      return JSON.parse(fs.readFileSync(this.keysFile, 'utf8'));
    } catch {
      return {};
    }
  }

  hasKey(provider) {
    return Boolean(this.readKeys()[provider]);
  }

  getKey(provider) {
    const stored = this.readKeys()[provider];
    if (!stored) return '';
    if (!this.safeStorage.isEncryptionAvailable()) throw new Error('The Keychain is not available, so the key cannot be read.');
    return this.safeStorage.decryptString(Buffer.from(stored, 'base64'));
  }

  setKey(provider, key) {
    const keys = this.readKeys();
    if (!key) {
      delete keys[provider];
    } else {
      if (!this.safeStorage.isEncryptionAvailable()) throw new Error('The Keychain is not available, so the key cannot be saved safely.');
      keys[provider] = this.safeStorage.encryptString(key).toString('base64');
    }
    fs.writeFileSync(this.keysFile, JSON.stringify(keys), { mode: 0o600 });
  }
}

module.exports = { SettingsStore, DEFAULTS };
