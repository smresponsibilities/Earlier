import { describe, expect, it } from 'vitest';
import { parseCaptureUrl } from '@earlier/core';
import { validImageRequest, validManualImageRequest, validSyntheticRequest } from '../media/protocol';
import { isHistoryCleared, isPackageSender } from '../media/sender';
import { safeTitle, sessionImageKey } from '../media/session';

const jpeg = 'data:image/jpeg;base64,AA==';
const navigation = { tabId: 1, openerTabId: null, navigationId: 'fixture', url: 'https://example.test/path' };
const id = 'fixture';
const chrome = 'chrome-extension://fixture/';
const moz = 'moz-extension://fixture/';

describe('local runtime message acceptance', () => {
  it('accepts documented package surfaces, rejecting missing or unrelated senders', () => {
    expect(isPackageSender({id, url: chrome + 'popup.html', tab: {}, frameId: 0}, id, chrome, 'page')).toBe(true);
    expect(isPackageSender({id, url: moz + 'popup.html'}, id, moz, 'page')).toBe(true);
    expect(isPackageSender({id, url: chrome + 'background.js'}, id, chrome, 'background')).toBe(true);
    expect(isPackageSender({id}, id, chrome, 'background')).toBe(true);
    expect(isPackageSender({id}, id, chrome, 'page')).toBe(false);
    expect(isPackageSender({id: 'other', url: chrome + 'popup.html'}, id, chrome, 'page')).toBe(false);
    expect(isPackageSender({id, url: 'https://example.test/'}, id, chrome, 'page')).toBe(false);
    expect(isPackageSender({id, url: chrome + 'popup.html', frameId: 1}, id, chrome, 'page')).toBe(false);
    expect(isPackageSender({id, url: chrome + 'popup.html', tab: {}}, id, chrome, 'background')).toBe(false);
  });
  it('checks action-specific message keys and rejects undocumented data', () => {
    const message = {route: 'synthetic-image', jpeg, navigation};
    expect(validSyntheticRequest(message)).toBe(true);
    expect(validImageRequest(message)).toBe(false);
    expect(validSyntheticRequest({...message, previousHash: '0000000000000000'})).toBe(false);
    expect(validSyntheticRequest({...message, navigation: {...navigation, extra: true}})).toBe(false);
    expect(validSyntheticRequest({...message, jpeg: ''})).toBe(false);
    expect(validImageRequest({route:'offscreen-image', jpeg, previousHash: undefined})).toBe(true);
    expect(validImageRequest({route:'offscreen-image', jpeg, previousHash: 'x'})).toBe(false);
    expect(isHistoryCleared({route:'history-import-cleared'})).toBe(true);
    expect(isHistoryCleared({route:'history-import-cleared', extra: true})).toBe(false);
    expect(isHistoryCleared(null)).toBe(false);
  });
  it('bounds capture URLs, and never conflates distinct navigation identities', async () => {
    expect(parseCaptureUrl('https://example.test/path')?.origin).toBe('https://example.test');
    expect(parseCaptureUrl('file:///example')).toBeNull();
    expect(parseCaptureUrl('https://example.test/' + 'x'.repeat(8192))).toBeNull();
    expect(await sessionImageKey(navigation)).not.toBe(await sessionImageKey({...navigation,url:navigation.url + '?page=2'}));
    await expect(sessionImageKey({...navigation,url:'file:///example'})).rejects.toThrow('Invalid navigation identity');
  });
});

describe('manual image pipeline guards', () => {
  it('accepts only dedup-flagged manual requests on the shared image pipeline', () => {
    expect(validManualImageRequest({route:'manual-image', jpeg, navigation, dedup:true})).toBe(true);
    expect(validManualImageRequest({route:'manual-image', jpeg, navigation, dedup:false})).toBe(true);
    expect(validManualImageRequest({route:'manual-image', jpeg, navigation})).toBe(false);
    expect(validManualImageRequest({route:'manual-image', jpeg, navigation, dedup:'yes'})).toBe(false);
    expect(validManualImageRequest({route:'synthetic-image', jpeg, navigation, dedup:true})).toBe(false);
    expect(validSyntheticRequest({route:'manual-image', jpeg, navigation, dedup:true})).toBe(false);
  });
  it('keys session dedup per window and navigation, so separate popup opens share one entry', async () => {
    const manual = {...navigation, navigationId:'w1'};
    expect(await sessionImageKey(manual)).toBe(await sessionImageKey({...manual}));
    expect(await sessionImageKey(manual)).not.toBe(await sessionImageKey({...manual, navigationId:'w2'}));
    expect(await sessionImageKey(manual)).not.toBe(await sessionImageKey({...manual, url:navigation.url + '?page=2'}));
  });
  it('sanitizes titles and drops sensitive locations entirely', () => {
    expect(safeTitle('  Report\tq  ', 'https://example.test/doc')).toBe('Reportq');
    expect(safeTitle('x'.repeat(600), 'https://example.test/doc')).toHaveLength(512);
    expect(safeTitle('Login page', 'https://example.test/login')).toBeUndefined();
    expect(safeTitle(undefined, 'https://example.test/')).toBeUndefined();
    expect(safeTitle('\u0000\u0007hidden', 'https://example.test/')).toBe('hidden');
    expect(safeTitle('   ', 'https://example.test/')).toBeUndefined();
    expect(safeTitle('Bank', 'file:///etc')).toBeUndefined();
  });
});
