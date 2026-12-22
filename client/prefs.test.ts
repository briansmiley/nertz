import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLAIN_LOOK, type Look } from '../shared/protocol';
import { cleanPrefs, deckStyleOf, DEFAULT_PREFS, gateLevel, GATE_MAX, hotkeyPressed, keyFree, lookOf, loudness, micGain, seenLook, takeKey } from './prefs';

describe('cleanPrefs: Tap to play', () => {
  it('is off unless you ticked it, and prefs stored before it was yours have it off', () => {
    expect(DEFAULT_PREFS.tapToMove).toBe(false);
    expect(cleanPrefs(null).tapToMove).toBe(false);
    expect(cleanPrefs({ muted: true }).tapToMove).toBe(false);
    expect(cleanPrefs({ tapToMove: true }).tapToMove).toBe(true);
    for (const bad of ['true', 1, null]) expect(cleanPrefs({ tapToMove: bad }).tapToMove).toBe(false);
  });
});

describe('cleanPrefs: Nertz pile on the left', () => {
  it('is off unless you ticked it, and prefs stored before it was yours have it off', () => {
    expect(DEFAULT_PREFS.nertzLeft).toBe(false);
    expect(cleanPrefs({ tapToMove: true }).nertzLeft).toBe(false);
    expect(cleanPrefs({ nertzLeft: true }).nertzLeft).toBe(true);
    for (const bad of ['true', 1, null]) expect(cleanPrefs({ nertzLeft: bad }).nertzLeft).toBe(false);
  });

  it('is told to the table with your look, and is kept with your account, in your deck style', () => {
    expect(lookOf(DEFAULT_PREFS)).not.toHaveProperty('nertzLeft');
    const on = { ...DEFAULT_PREFS, nertzLeft: true };
    expect(lookOf(on).nertzLeft).toBe(true);
    expect(deckStyleOf(on)).toEqual({ look: { ...PLAIN_LOOK, nertzLeft: true }, fourColour: false });
  });
});

describe('cleanPrefs: Show frame rate', () => {
  it('is off unless you ticked it, and prefs stored before it was yours have it off', () => {
    expect(DEFAULT_PREFS.fps).toBe(false);
    expect(cleanPrefs({ ping: true }).fps).toBe(false);
    expect(cleanPrefs({ fps: true }).fps).toBe(true);
    for (const bad of ['true', 1, null]) expect(cleanPrefs({ fps: bad }).fps).toBe(false);
  });
});

describe('cleanPrefs: four-colour suits', () => {
  it('is off unless you ticked it', () => {
    expect(DEFAULT_PREFS.fourColour).toBe(false);
    expect(cleanPrefs({ muted: true }).fourColour).toBe(false);
    expect(cleanPrefs({ fourColour: true }).fourColour).toBe(true);
    for (const bad of ['true', 1, null]) expect(cleanPrefs({ fourColour: bad }).fourColour).toBe(false);
  });
});

describe('cleanPrefs: fast end of round', () => {
  it('is off unless you ticked it', () => {
    expect(DEFAULT_PREFS.fastFinale).toBe(false);
    expect(cleanPrefs({ muted: true }).fastFinale).toBe(false);
    expect(cleanPrefs({ fastFinale: true }).fastFinale).toBe(true);
    for (const bad of ['true', 1, null]) expect(cleanPrefs({ fastFinale: bad }).fastFinale).toBe(false);
  });
});

describe('cleanPrefs: the score beside a name at the table', () => {
  it('is the average unless the total was chosen', () => {
    expect(cleanPrefs(null).tableTotal).toBe(false);
    expect(cleanPrefs({ tableTotal: true }).tableTotal).toBe(true);
    for (const bad of ['true', 1, null]) expect(cleanPrefs({ tableTotal: bad }).tableTotal).toBe(false);
  });
});

describe('cleanPrefs: win percentage', () => {
  it('is on only when stored as true', () => {
    expect(cleanPrefs(null).realAverage).toBe(false);
    expect(cleanPrefs({ realAverage: true }).realAverage).toBe(true);
    expect(cleanPrefs({ realAverage: 1 }).realAverage).toBe(false);
    expect(cleanPrefs(null).winPercent).toBe(false);
    expect(cleanPrefs({ winPercent: true }).winPercent).toBe(true);
    for (const bad of ['true', 1, null]) expect(cleanPrefs({ winPercent: bad }).winPercent).toBe(false);
  });
});

describe('cleanPrefs: the score sheet\'s sort', () => {
  it('keeps a column and its direction, and falls back to the round\'s points', () => {
    expect(cleanPrefs(null).sheetSort).toEqual({ by: 'round', reversed: false });
    expect(cleanPrefs({ sheetSort: { by: 'average', reversed: true } }).sheetSort).toEqual({ by: 'average', reversed: true });
    expect(cleanPrefs({ sheetSort: { by: 'name' } }).sheetSort).toEqual({ by: 'name', reversed: false });
    for (const bad of ['name', 3, null, { by: 'nope', reversed: true }]) expect(cleanPrefs({ sheetSort: bad }).sheetSort).toEqual({ by: 'round', reversed: false });
  });
});

describe('cleanPrefs: hotkeys', () => {
  it('gives the defaults to prefs stored before there were any (or before the sound key)', () => {
    expect(cleanPrefs(null)).toMatchObject({ soundKey: 'KeyM', voiceKey: 'KeyV', pauseKey: 'KeyP' });
    expect(cleanPrefs({ muted: true, voiceKey: 'KeyB' })).toMatchObject({ muted: true, soundKey: 'KeyM', voiceKey: 'KeyB' });
    expect(cleanPrefs({ voiceKey: null })).toMatchObject({ soundKey: 'KeyM', voiceKey: null });
  });

  it('gives the pause key P to prefs stored before it was a hotkey, unless another has P', () => {
    expect(cleanPrefs({ soundKey: 'KeyS', voiceKey: 'KeyB' })).toMatchObject({ soundKey: 'KeyS', voiceKey: 'KeyB', pauseKey: 'KeyP' });
    expect(cleanPrefs({ soundKey: 'KeyP' })).toMatchObject({ soundKey: 'KeyP', pauseKey: null });
    expect(cleanPrefs({ pauseKey: 'KeyK' })).toMatchObject({ pauseKey: 'KeyK' });
    expect(cleanPrefs({ pauseKey: null })).toMatchObject({ pauseKey: null });
  });

  it('keeps a key chosen, and none', () => {
    expect(cleanPrefs({ soundKey: 'KeyS', voiceKey: 'Digit7' })).toMatchObject({ soundKey: 'KeyS', voiceKey: 'Digit7' });
    expect(cleanPrefs({ soundKey: null, voiceKey: null })).toMatchObject({ soundKey: null, voiceKey: null });
  });

  it('puts back the default for a key the game uses, a modifier, or anything damaged', () => {
    for (const bad of ['Space', 'Enter', 'Escape', 'Tab', 'ShiftLeft', 'MetaRight', 'Backspace', 'Delete', '', 'Key-M', 'x'.repeat(21), 7, true, {}])
      expect(cleanPrefs({ soundKey: bad, voiceKey: bad, pauseKey: bad })).toMatchObject({ soundKey: DEFAULT_PREFS.soundKey, voiceKey: DEFAULT_PREFS.voiceKey, pauseKey: DEFAULT_PREFS.pauseKey });
  });

  it('never gives both the same key', () => {
    expect(cleanPrefs({ soundKey: 'KeyX', voiceKey: 'KeyX' })).toMatchObject({ soundKey: 'KeyX', voiceKey: 'KeyV' });
    expect(cleanPrefs({ soundKey: 'KeyV', voiceKey: 'KeyV' })).toMatchObject({ soundKey: 'KeyV', voiceKey: null });
    expect(cleanPrefs({ soundKey: 'KeyV' })).toMatchObject({ soundKey: 'KeyV', voiceKey: null });
    expect(cleanPrefs({ voiceKey: 'KeyM' })).toMatchObject({ soundKey: 'KeyM', voiceKey: 'KeyV' });
    expect(cleanPrefs({ voiceKey: 'KeyX', pauseKey: 'KeyX' })).toMatchObject({ voiceKey: 'KeyX', pauseKey: 'KeyP' });
  });
});

describe('cleanPrefs: levels', () => {
  it('default to everything at full but the cards, yours a little under and others\' quieter', () => {
    expect(cleanPrefs(null).levels).toEqual({ master: 1, mine: 0.8, others: 0.4, voice: 1 });
  });

  it('keeps levels stored as such, and mends a damaged one', () => {
    const levels = { master: 0.6, mine: 0.2, others: 0.9, voice: 0.45 };
    expect(cleanPrefs({ levels }).levels).toEqual(levels);
    expect(cleanPrefs({ levels: { ...levels, voice: 7, mine: 'loud' } }).levels).toEqual({ ...levels, voice: 1, mine: DEFAULT_PREFS.levels.mine });
    expect(cleanPrefs({ levels: { master: -1 } }).levels).toEqual({ ...DEFAULT_PREFS.levels, master: 0 });
    expect(cleanPrefs({ levels: 'all of them' }).levels).toEqual(DEFAULT_PREFS.levels);
    expect(cleanPrefs(cleanPrefs({ levels: { mine: 0.3, others: 0.7 } }))).toEqual(cleanPrefs({ levels: { mine: 0.3, others: 0.7 } }));
  });
});

describe('cleanPrefs: the microphone', () => {
  it('leaves your voice as it was by default: at full, with no gate', () => {
    expect(cleanPrefs(null).mic).toEqual({ level: 1, gate: 0 });
    expect(cleanPrefs({ levels: { master: 0.5 } }).mic).toEqual(DEFAULT_PREFS.mic);
    expect(micGain(DEFAULT_PREFS.mic)).toBe(1);
    expect(gateLevel(DEFAULT_PREFS.mic)).toBe(0);
  });

  it('keeps a level up to twice as loud and a gate up to its top, and mends a damaged one', () => {
    expect(cleanPrefs({ mic: { level: 1.6, gate: 0.3 } }).mic).toEqual({ level: 1.6, gate: 0.3 });
    expect(cleanPrefs({ mic: { level: 9, gate: 2 } }).mic).toEqual({ level: 2, gate: 1 });
    expect(cleanPrefs({ mic: { level: -1, gate: 'loud' } }).mic).toEqual({ level: 0, gate: 0 });
    expect(cleanPrefs({ mic: { level: 'quiet' } }).mic).toEqual({ level: 1, gate: 0 });
    expect(cleanPrefs({ mic: 'on' }).mic).toEqual(DEFAULT_PREFS.mic);
  });

  it('squares both, as the volume is', () => {
    expect(micGain({ level: 2, gate: 0 })).toBe(4);
    expect(micGain({ level: 0.5, gate: 0 })).toBe(0.25);
    expect(gateLevel({ level: 1, gate: 1 })).toBe(GATE_MAX);
    expect(gateLevel({ level: 1, gate: 0.5 })).toBeCloseTo(GATE_MAX / 4, 9);
  });
});

describe('loudness', () => {
  const levels = { master: 0.5, mine: 0.8, others: 0.4, voice: 1 };
  it('is the master times the channel, squared', () => {
    expect(loudness({ muted: false, levels }, 'mine')).toBeCloseTo(0.16, 9);
    expect(loudness({ muted: false, levels }, 'others')).toBeCloseTo(0.04, 9);
    expect(loudness({ muted: false, levels }, 'voice')).toBeCloseTo(0.25, 9);
    expect(loudness({ muted: false, levels: { ...levels, master: 0 } }, 'voice')).toBe(0);
  });
  it('mutes the game, not voice chat', () => {
    expect(loudness({ muted: true, levels }, 'mine')).toBe(0);
    expect(loudness({ muted: true, levels }, 'others')).toBe(0);
    expect(loudness({ muted: true, levels }, 'voice')).toBeCloseTo(0.25, 9);
  });
});

describe('keyFree', () => {
  const none = { soundKey: null, voiceKey: null, pauseKey: null };
  const keys = { soundKey: 'KeyM', voiceKey: 'KeyV', pauseKey: 'KeyP' };
  it('refuses the other hotkey, but not the key the same one already has', () => {
    expect(keyFree(keys, 'soundKey', 'KeyV')).toBe(false);
    expect(keyFree(keys, 'voiceKey', 'KeyM')).toBe(false);
    expect(keyFree(keys, 'soundKey', 'KeyM')).toBe(true);
    expect(keyFree(keys, 'soundKey', 'KeyP')).toBe(false);
    expect(keyFree(keys, 'pauseKey', 'KeyM')).toBe(false);
    expect(keyFree(keys, 'pauseKey', 'KeyP')).toBe(true);
    expect(keyFree({ ...none, soundKey: 'KeyM' }, 'voiceKey', 'KeyN')).toBe(true);
  });
  it('refuses the keys the game uses', () => {
    for (const code of ['Space', 'Enter', 'Escape', 'Tab']) for (const k of ['soundKey', 'pauseKey'] as const) expect(keyFree(none, k, code)).toBe(false);
  });
  it("lets P go to another hotkey: it is the pause key's own, not the game's", () => {
    expect(keyFree(none, 'soundKey', 'KeyP')).toBe(true);
  });
});

describe('takeKey', () => {
  const keys = { soundKey: 'KeyM', voiceKey: 'KeyV', pauseKey: 'KeyP' };
  it('takes a key the other hotkey has, and leaves that one with none', () => {
    expect(takeKey(keys, 'soundKey', 'KeyV')).toEqual({ soundKey: 'KeyV', voiceKey: null });
    expect(takeKey(keys, 'voiceKey', 'KeyM')).toEqual({ voiceKey: 'KeyM', soundKey: null });
    expect(takeKey(keys, 'soundKey', 'KeyP')).toEqual({ soundKey: 'KeyP', pauseKey: null });
    expect(takeKey(keys, 'pauseKey', 'KeyV')).toEqual({ pauseKey: 'KeyV', voiceKey: null });
  });
  it('takes a key nobody has, and touches nothing else', () => {
    expect(takeKey(keys, 'soundKey', 'KeyB')).toEqual({ soundKey: 'KeyB' });
    expect(takeKey(keys, 'soundKey', 'KeyM')).toEqual({ soundKey: 'KeyM' });
    expect(takeKey(keys, 'pauseKey', 'KeyK')).toEqual({ pauseKey: 'KeyK' });
  });
  it('refuses a key the game uses, and a modifier', () => {
    for (const code of ['Space', 'Escape', 'ShiftLeft', 'Backspace']) for (const k of ['soundKey', 'pauseKey'] as const) expect(takeKey(keys, k, code)).toBeNull();
  });
});

describe('hotkeyPressed', () => {
  const press = (over: Partial<KeyboardEvent> = {}) => ({ code: 'KeyM', repeat: false, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, target: null, ...over }) as KeyboardEvent;
  it('is the key pressed bare', () => {
    expect(hotkeyPressed(press(), 'KeyM')).toBe(true);
    expect(hotkeyPressed(press(), 'KeyV')).toBe(false);
    expect(hotkeyPressed(press(), null)).toBe(false);
  });
  it('is not the key with a modifier, or held down', () => {
    for (const over of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { repeat: true }]) expect(hotkeyPressed(press(over), 'KeyM')).toBe(false);
  });
});

describe('your deck style', () => {
  afterEach(() => vi.resetModules());
  const fresh = (): Promise<typeof import('./prefs')> => (vi.resetModules(), import('./prefs'));

  it('is your look and the four colours, and no more of your prefs', () => {
    expect(deckStyleOf(DEFAULT_PREFS)).toEqual({ look: PLAIN_LOOK, fourColour: false });
    expect(deckStyleOf(cleanPrefs({ deck: 'pixel', night: true, back: 'damask', bare: true, colour: 4, fourColour: true, middleFaces: 'big' }))).toEqual({ look: { deck: 'pixel', night: true, backs: { k: 'own', back: 'damask' }, bare: true, colour: 4 }, fourColour: true });
    expect(deckStyleOf({ ...DEFAULT_PREFS, back: 'damask', random: 'all' })).toEqual({ look: { ...PLAIN_LOOK, backs: { k: 'lot', lot: 'all', drawn: null } }, fourColour: false });
  });

  it('is said as you change any of it, and not as anything else changes, the same is chosen again, or the account\'s is taken over', async () => {
    const prefs = await fresh();
    let chosen = 0;
    prefs.onStyleChosen(() => chosen++);
    prefs.setPrefs({ muted: true, middleFaces: 'big' });
    prefs.setPrefs({ back: 'plain', random: null, deck: 'modern' });
    expect(chosen).toBe(0);
    prefs.setPrefs({ back: 'damask' });
    prefs.setPrefs({ bare: true });
    prefs.setPrefs({ colour: 3 });
    prefs.setPrefs({ random: 'all' });
    prefs.setPrefs({ deck: 'pixel' });
    prefs.setPrefs({ night: true });
    prefs.setPrefs({ fourColour: true });
    prefs.setPrefs({ nertzLeft: true });
    expect(chosen).toBe(8);
    prefs.takeStyle({ look: { ...PLAIN_LOOK, deck: 'classic', backs: { k: 'own', back: 'hilbert' } }, fourColour: false });
    expect(chosen).toBe(8);
    expect(prefs.getPrefs()).toMatchObject({ deck: 'classic', night: false, fourColour: false, back: 'hilbert', random: null, bare: false, colour: null, nertzLeft: false, muted: true, middleFaces: 'big' });
    prefs.takeStyle({ look: { ...PLAIN_LOOK, night: true, backs: { k: 'lot', lot: 'all', drawn: null }, bare: true, colour: 2, nertzLeft: true }, fourColour: true });
    expect(prefs.getPrefs()).toMatchObject({ deck: 'modern', night: true, fourColour: true, back: 'hilbert', random: 'all', bare: true, colour: 2, nertzLeft: true });
  });
});

describe("seenLook: someone's cards on your screen", () => {
  const theirs: Look = { deck: 'pixel', night: true, backs: { k: 'own', back: 'hilbert' }, bare: true };
  const mine = { deck: 'cute', night: false } as const;

  it("is as they chose them", () => {
    expect(seenLook({ ...mine, middleFaces: 'owner' }, theirs, 'table')).toBe(theirs);
    expect(seenLook(DEFAULT_PREFS, theirs, 'table')).toBe(theirs);
  });

  it('has your faces in the middle, light or dark as yours are, and still their backs', () => {
    expect(seenLook({ ...mine, middleFaces: 'mine' }, theirs, 'table')).toEqual({ deck: 'cute', night: false, backs: theirs.backs, bare: true });
  });

  it('has Big print in the middle, light or dark as yours are, and still their backs; your own cards too', () => {
    expect(seenLook({ ...mine, middleFaces: 'big' }, theirs, 'table')).toEqual({ deck: 'big', night: false, backs: theirs.backs, bare: true });
    expect(seenLook({ deck: 'pixel', night: true, middleFaces: 'big' }, PLAIN_LOOK, 'table')).toEqual({ ...PLAIN_LOOK, deck: 'big', night: true });
  });

  it('leaves the cards in a hand, theirs and yours, as their owners chose them', () => {
    for (const faces of ['mine', 'big'] as const) {
      expect(seenLook({ ...mine, middleFaces: faces }, theirs, 'theirs')).toBe(theirs);
      expect(seenLook({ deck: 'pixel', night: true, middleFaces: faces }, PLAIN_LOOK, 'yours')).toBe(PLAIN_LOOK);
    }
  });

  it("is by the screen's size until chosen, and kept once it is; Owner's stored before was never chosen, and a stored myFaces box is Mine", () => {
    expect(cleanPrefs(null).middleFaces).toBeNull();
    expect(cleanPrefs({ middleFaces: 'big' }).middleFaces).toBe('big');
    expect(cleanPrefs({ middleFaces: 'mine' }).middleFaces).toBe('mine');
    expect(cleanPrefs({ middleFaces: 'owner' }).middleFaces).toBe('owner');
    expect(cleanPrefs({ middleFaces: 'huge' }).middleFaces).toBeNull();
    expect(cleanPrefs({ faces: 'owner' }).middleFaces).toBeNull();
    expect(cleanPrefs({ faces: 'big' }).middleFaces).toBe('big');
    expect(cleanPrefs({ faces: 'mine' }).middleFaces).toBe('mine');
    expect(cleanPrefs({ myFaces: true }).middleFaces).toBe('mine');
    expect(cleanPrefs({ myFaces: false }).middleFaces).toBeNull();
    expect(cleanPrefs({ myFaces: 'yes' }).middleFaces).toBeNull();
  });

  it("is Big print in the middle on a small screen and the owners' on a large one, when not chosen", async () => {
    const small = { matches: true };
    vi.stubGlobal('matchMedia', () => small);
    vi.resetModules(); // (the screen's size is asked of one query, made as the module loads)
    const { seenLook } = await import('./prefs');
    expect(seenLook({ ...mine, middleFaces: null }, theirs, 'table')).toEqual({ deck: 'big', night: false, backs: theirs.backs, bare: true });
    expect(seenLook({ ...mine, middleFaces: null }, theirs, 'theirs')).toBe(theirs);
    expect(seenLook({ ...mine, middleFaces: 'owner' }, theirs, 'table')).toBe(theirs);
    small.matches = false;
    expect(seenLook({ ...mine, middleFaces: null }, theirs, 'table')).toBe(theirs);
    expect(seenLook({ ...mine, middleFaces: 'big' }, theirs, 'table').deck).toBe('big');
    vi.unstubAllGlobals();
  });
});

describe('cleanPrefs: offline', () => {
  it('is online unless it was plainly chosen: prefs stored before there was the choice, or damaged, are online', () => {
    expect(DEFAULT_PREFS.offline).toBe(false);
    expect(cleanPrefs(null).offline).toBe(false);
    expect(cleanPrefs({ offline: 'yes' }).offline).toBe(false);
    expect(cleanPrefs({ offline: true }).offline).toBe(true);
  });
});

describe('cleanPrefs: your colour', () => {
  it('is none unless one of the ten was chosen, and the table is told only of one chosen', () => {
    expect(DEFAULT_PREFS.colour).toBeNull();
    expect(cleanPrefs({ muted: true }).colour).toBeNull();
    expect(cleanPrefs({ colour: 0 }).colour).toBe(0);
    expect(cleanPrefs({ colour: 9 }).colour).toBe(9);
    for (const bad of [10, -1, 2.5, '2', true]) expect(cleanPrefs({ colour: bad }).colour).toBeNull();
    expect(lookOf(DEFAULT_PREFS)).not.toHaveProperty('colour');
    expect(lookOf({ ...DEFAULT_PREFS, colour: 0 }).colour).toBe(0);
  });
});
