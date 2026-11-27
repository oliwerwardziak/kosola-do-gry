import { ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Music, Pause, Play, RotateCcw, Upload } from 'lucide-react';
import {
  DeckId,
  DjInstrument,
  DjPercussionId,
  audioEngine,
} from '../audio/audioEngine';
import { SOUND_EFFECTS, SoundEffect } from '../data/sounds';

interface DeckUiState {
  selectedTrackId: string;
  customFileName: string | null;
  customBuffer: AudioBuffer | null;
  isPlaying: boolean;
  volume: number;
  tempo: number;
  eqLow: number;
  eqMid: number;
  eqHigh: number;
}

interface PianoKey {
  note: string;
  freq: number;
  isBlack: boolean;
  keyHint: string;
  keyCode: string;
  whiteIndex: number; // position along white keys for black key placement
}

const PIANO_KEYS: PianoKey[] = [
  { note: 'C4', freq: 261.63, isBlack: false, keyHint: 'A', keyCode: 'KeyA', whiteIndex: 0 },
  { note: 'C#4', freq: 277.18, isBlack: true, keyHint: 'W', keyCode: 'KeyW', whiteIndex: 0 },
  { note: 'D4', freq: 293.66, isBlack: false, keyHint: 'S', keyCode: 'KeyS', whiteIndex: 1 },
  { note: 'D#4', freq: 311.13, isBlack: true, keyHint: 'E', keyCode: 'KeyE', whiteIndex: 1 },
  { note: 'E4', freq: 329.63, isBlack: false, keyHint: 'D', keyCode: 'KeyD', whiteIndex: 2 },
  { note: 'F4', freq: 349.23, isBlack: false, keyHint: 'F', keyCode: 'KeyF', whiteIndex: 3 },
  { note: 'F#4', freq: 369.99, isBlack: true, keyHint: 'T', keyCode: 'KeyT', whiteIndex: 3 },
  { note: 'G4', freq: 392.0, isBlack: false, keyHint: 'G', keyCode: 'KeyG', whiteIndex: 4 },
  { note: 'G#4', freq: 415.3, isBlack: true, keyHint: 'Y', keyCode: 'KeyY', whiteIndex: 4 },
  { note: 'A4', freq: 440.0, isBlack: false, keyHint: 'H', keyCode: 'KeyH', whiteIndex: 5 },
  { note: 'A#4', freq: 466.16, isBlack: true, keyHint: 'U', keyCode: 'KeyU', whiteIndex: 5 },
  { note: 'B4', freq: 493.88, isBlack: false, keyHint: 'J', keyCode: 'KeyJ', whiteIndex: 6 },
  { note: 'C5', freq: 523.25, isBlack: false, keyHint: 'K', keyCode: 'KeyK', whiteIndex: 7 },
  { note: 'C#5', freq: 554.37, isBlack: true, keyHint: 'O', keyCode: 'KeyO', whiteIndex: 7 },
  { note: 'D5', freq: 587.33, isBlack: false, keyHint: 'L', keyCode: 'KeyL', whiteIndex: 8 },
  { note: 'D#5', freq: 622.25, isBlack: true, keyHint: 'P', keyCode: 'KeyP', whiteIndex: 8 },
  { note: 'E5', freq: 659.25, isBlack: false, keyHint: ';', keyCode: 'Semicolon', whiteIndex: 9 },
  { note: 'F5', freq: 698.46, isBlack: false, keyHint: "'", keyCode: 'Quote', whiteIndex: 10 },
];

const INSTRUMENTS: Array<{ id: DjInstrument; label: string }> = [
  { id: 'bells', label: 'Dzwonki / Pozytywka' },
  { id: 'harp', label: 'Harfa' },
  { id: 'organ', label: 'Organy kościelne' },
  { id: 'flute', label: 'Flet pasterski' },
  { id: 'brass', label: 'Trąbka / Fanfara' },
  { id: 'strings', label: 'Smyczki / Chór' },
];

const DRUM_PADS: Array<{ id: DjPercussionId; label: string; keyHint: string; keyCode: string }> = [
  { id: 'kick', label: 'Kocioł / Bęben', keyHint: '1', keyCode: 'Digit1' },
  { id: 'snare', label: 'Werbel', keyHint: '2', keyCode: 'Digit2' },
  { id: 'hihat', label: 'Talerz', keyHint: '3', keyCode: 'Digit3' },
  { id: 'sleigh', label: 'Janczary (sanie)', keyHint: '4', keyCode: 'Digit4' },
  { id: 'clap', label: 'Klaśnięcie', keyHint: '5', keyCode: 'Digit5' },
  { id: 'triangle', label: 'Trójkąt', keyHint: '6', keyCode: 'Digit6' },
  { id: 'gong', label: 'Gong', keyHint: '7', keyCode: 'Digit7' },
  { id: 'fanfare_hit', label: 'Akord Fanfary', keyHint: '8', keyCode: 'Digit8' },
];

const SEQUENCER_LANES: Array<{ id: DjPercussionId; label: string }> = [
  { id: 'kick', label: 'Kocioł' },
  { id: 'snare', label: 'Werbel' },
  { id: 'sleigh', label: 'Janczary' },
  { id: 'hihat', label: 'Talerz' },
];

const DEFAULT_PATTERN: Record<DjPercussionId, boolean[]> = {
  kick: [true, false, false, false, true, false, false, false],
  snare: [false, false, true, false, false, false, true, false],
  sleigh: [true, true, true, true, true, true, true, true],
  hihat: [false, true, false, true, false, true, false, true],
  clap: Array(8).fill(false),
  triangle: Array(8).fill(false),
  gong: Array(8).fill(false),
  fanfare_hit: Array(8).fill(false),
};

export function DjConsoleView() {
  const continuousTracks = useMemo(
    () => SOUND_EFFECTS.filter((s) => s.continuous || s.loopable),
    []
  );

  const [decks, setDecks] = useState<Record<DeckId, DeckUiState>>({
    A: {
      selectedTrackId: continuousTracks[0]?.id ?? 'music-heaven-continuous',
      customFileName: null,
      customBuffer: null,
      isPlaying: false,
      volume: 85,
      tempo: 1.0,
      eqLow: 0,
      eqMid: 0,
      eqHigh: 0,
    },
    B: {
      selectedTrackId: continuousTracks[2]?.id ?? 'music-dark-continuous',
      customFileName: null,
      customBuffer: null,
      isPlaying: false,
      volume: 85,
      tempo: 1.0,
      eqLow: 0,
      eqMid: 0,
      eqHigh: 0,
    },
  });

  const [crossfader, setCrossfader] = useState(0); // -100 to 100
  const [instrument, setInstrument] = useState<DjInstrument>('bells');
  const [pressedNotes, setPressedNotes] = useState<Set<string>>(() => new Set());
  const [activeDrumPads, setActiveDrumPads] = useState<Set<DjPercussionId>>(() => new Set());
  const drumTimersRef = useRef<Partial<Record<DjPercussionId, number>>>({});

  // 8-step beat sequencer
  const [bpm, setBpm] = useState(96);
  const [beatPlaying, setBeatPlaying] = useState(false);
  const [currentStep, setCurrentStep] = useState(0);
  const [pattern, setPattern] = useState<Record<string, boolean[]>>(() => ({
    kick: [...DEFAULT_PATTERN.kick],
    snare: [...DEFAULT_PATTERN.snare],
    sleigh: [...DEFAULT_PATTERN.sleigh],
    hihat: [...DEFAULT_PATTERN.hihat],
  }));

  const patternRef = useRef(pattern);
  patternRef.current = pattern;

  const trackById = useMemo(
    () => new Map<string, SoundEffect>(continuousTracks.map((t) => [t.id, t])),
    [continuousTracks]
  );

  // Stop decks & live notes when leaving DJ console? Actually let's keep decks cleanly synced on unmount
  useEffect(() => {
    return () => {
      audioEngine.stopDeck('A');
      audioEngine.stopDeck('B');
      PIANO_KEYS.forEach((k) => audioEngine.stopLiveNote(k.note));
      Object.values(drumTimersRef.current).forEach((id) => {
        if (id !== undefined) window.clearTimeout(id);
      });
    };
  }, []);

  // Sequencer clock
  useEffect(() => {
    if (!beatPlaying) return;
    const stepMs = (60 / bpm / 2) * 1000; // eighth-note groove
    let step = 0;

    const tick = () => {
      const p = patternRef.current;
      SEQUENCER_LANES.forEach((lane) => {
        if (p[lane.id]?.[step]) {
          audioEngine.playDjPercussion(lane.id);
        }
      });
      setCurrentStep(step);
      step = (step + 1) % 8;
    };

    tick();
    const id = window.setInterval(tick, stepMs);
    return () => window.clearInterval(id);
  }, [beatPlaying, bpm]);

  const handleNoteDown = useCallback(
    (key: PianoKey) => {
      setPressedNotes((prev) => {
        if (prev.has(key.note)) return prev;
        const next = new Set(prev);
        next.add(key.note);
        return next;
      });
      audioEngine.startLiveNote(key.note, instrument, key.freq);
    },
    [instrument]
  );

  const handleNoteUp = useCallback((key: PianoKey) => {
    setPressedNotes((prev) => {
      if (!prev.has(key.note)) return prev;
      const next = new Set(prev);
      next.delete(key.note);
      return next;
    });
    audioEngine.stopLiveNote(key.note);
  }, []);

  const triggerPad = useCallback((padId: DjPercussionId) => {
    audioEngine.playDjPercussion(padId);
    setActiveDrumPads((prev) => {
      const next = new Set(prev);
      next.add(padId);
      return next;
    });
    const prevTimer = drumTimersRef.current[padId];
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
    }
    drumTimersRef.current[padId] = window.setTimeout(() => {
      setActiveDrumPads((curr) => {
        if (!curr.has(padId)) return curr;
        const next = new Set(curr);
        next.delete(padId);
        return next;
      });
    }, 150);
  }, []);

  // Computer keyboard support for playing melodies live (A-L, W-P) and rhythm pads (1-8)
  useEffect(() => {
    const keyMap = new Map(PIANO_KEYS.map((k) => [k.keyCode, k]));
    const padKeyMap = new Map(DRUM_PADS.map((p) => [p.keyCode, p.id]));

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target?.tagName === 'INPUT' ||
        target?.tagName === 'SELECT' ||
        target?.tagName === 'TEXTAREA'
      ) {
        return;
      }
      if (e.repeat) return;
      const matchedPad = padKeyMap.get(e.code);
      if (matchedPad) {
        e.preventDefault();
        triggerPad(matchedPad);
        return;
      }
      const matched = keyMap.get(e.code);
      if (matched) {
        e.preventDefault();
        handleNoteDown(matched);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const matched = keyMap.get(e.code);
      if (matched) {
        handleNoteUp(matched);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [handleNoteDown, handleNoteUp, triggerPad]);

  const toggleDeckPlay = (deckId: DeckId) => {
    const state = decks[deckId];
    if (state.isPlaying) {
      audioEngine.stopDeck(deckId);
      setDecks((prev) => ({ ...prev, [deckId]: { ...prev[deckId], isPlaying: false } }));
      return;
    }

    if (state.customBuffer) {
      audioEngine.startDeck(deckId, { sourceType: 'file', buffer: state.customBuffer });
      setDecks((prev) => ({ ...prev, [deckId]: { ...prev[deckId], isPlaying: true } }));
      return;
    }

    const track = trackById.get(state.selectedTrackId);
    if (!track) return;
    audioEngine.startDeck(deckId, {
      sourceType: 'synth',
      synthId: track.synthId,
      durationSec: track.durationSec,
    });
    setDecks((prev) => ({ ...prev, [deckId]: { ...prev[deckId], isPlaying: true } }));
  };

  const handleSelectDeckTrack = (deckId: DeckId, trackId: string) => {
    const wasPlaying = decks[deckId].isPlaying;
    setDecks((prev) => ({
      ...prev,
      [deckId]: {
        ...prev[deckId],
        selectedTrackId: trackId,
        customFileName: null,
        customBuffer: null,
      },
    }));
    if (wasPlaying) {
      const track = trackById.get(trackId);
      if (track) {
        audioEngine.startDeck(deckId, {
          sourceType: 'synth',
          synthId: track.synthId,
          durationSec: track.durationSec,
        });
      }
    }
  };

  const handleUploadFile = async (deckId: DeckId, e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const buffer = await audioEngine.decodeAudioFile(file);
      const wasPlaying = decks[deckId].isPlaying;
      setDecks((prev) => ({
        ...prev,
        [deckId]: {
          ...prev[deckId],
          customFileName: file.name,
          customBuffer: buffer,
        },
      }));
      if (wasPlaying) {
        audioEngine.startDeck(deckId, { sourceType: 'file', buffer });
      }
    } catch {
      // ignore unsupported audio file
    }
    e.target.value = '';
  };

  const updateDeckVolume = (deckId: DeckId, volume: number) => {
    setDecks((prev) => ({ ...prev, [deckId]: { ...prev[deckId], volume } }));
    audioEngine.setDeckVolume(deckId, volume / 100);
  };

  const updateDeckTempo = (deckId: DeckId, tempo: number) => {
    setDecks((prev) => ({ ...prev, [deckId]: { ...prev[deckId], tempo } }));
    audioEngine.setDeckTempo(deckId, tempo);
  };

  const updateDeckEq = (deckId: DeckId, band: 'low' | 'mid' | 'high', val: number) => {
    setDecks((prev) => ({
      ...prev,
      [deckId]: {
        ...prev[deckId],
        eqLow: band === 'low' ? val : prev[deckId].eqLow,
        eqMid: band === 'mid' ? val : prev[deckId].eqMid,
        eqHigh: band === 'high' ? val : prev[deckId].eqHigh,
      },
    }));
    audioEngine.setDeckEq(deckId, band, val);
  };

  const resetDeckEq = (deckId: DeckId) => {
    setDecks((prev) => ({
      ...prev,
      [deckId]: { ...prev[deckId], eqLow: 0, eqMid: 0, eqHigh: 0, tempo: 1.0 },
    }));
    audioEngine.setDeckEq(deckId, 'low', 0);
    audioEngine.setDeckEq(deckId, 'mid', 0);
    audioEngine.setDeckEq(deckId, 'high', 0);
    audioEngine.setDeckTempo(deckId, 1.0);
  };

  const handleCrossfader = (val: number) => {
    setCrossfader(val);
    audioEngine.setCrossfader(val / 100);
  };

  const toggleStep = (laneId: DjPercussionId, stepIndex: number) => {
    setPattern((prev) => {
      const row = [...(prev[laneId] ?? Array(8).fill(false))];
      row[stepIndex] = !row[stepIndex];
      return { ...prev, [laneId]: row };
    });
  };

  const whiteKeys = PIANO_KEYS.filter((k) => !k.isBlack);
  const blackKeys = PIANO_KEYS.filter((k) => k.isBlack);

  return (
    <section className="space-y-6">
      <div className="border-b border-slate-200 dark:border-slate-800 pb-4">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          Konsola DJ — Miksuj i graj muzykę na żywo
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Łącz dwa podkłady lub własne pliki MP3/WAV płynnym suwakiem Crossfader, ustawiaj barwę EQ i graj własne melodie na klawiszach oraz perkusji.
        </p>
      </div>

      {/* Dual DJ Decks + Crossfader */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {(['A', 'B'] as DeckId[]).map((deckId) => {
          const d = decks[deckId];
          return (
            <div
              key={deckId}
              className={`rounded-lg border p-4 sm:p-5 space-y-4 transition-colors ${
                d.isPlaying
                  ? 'border-amber-500 bg-amber-50/40 dark:border-amber-500/70 dark:bg-[#151D2B]'
                  : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-[#131A26]'
              }`}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Music className="h-4 w-4 text-amber-500" />
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Odtwarzacz {deckId}
                  </h2>
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    · {d.isPlaying ? 'Gra w pętli' : 'Zatrzymany'}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => resetDeckEq(deckId)}
                  title="Resetuj korektor i tempo"
                  className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Reset</span>
                </button>
              </div>

              {/* Track selector or MP3 upload */}
              <div className="flex flex-col gap-2 sm:flex-row">
                <select
                  value={d.customFileName ? '__custom__' : d.selectedTrackId}
                  onChange={(e) => {
                    if (e.target.value !== '__custom__') {
                      handleSelectDeckTrack(deckId, e.target.value);
                    }
                  }}
                  aria-label={`Wybierz ścieżkę dla Odtwarzacza ${deckId}`}
                  className="flex-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:border-amber-500 focus:outline-none"
                >
                  {d.customFileName && (
                    <option value="__custom__">Plik: {d.customFileName}</option>
                  )}
                  {continuousTracks.map((t) => (
                    <option key={t.id} value={t.id}>
                      #{String(t.number).padStart(2, '0')} {t.title}
                    </option>
                  ))}
                </select>

                <label className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0">
                  <Upload className="h-3.5 w-3.5" />
                  <span>Własny plik MP3/WAV</span>
                  <input
                    type="file"
                    accept="audio/*"
                    onChange={(e) => void handleUploadFile(deckId, e)}
                    className="sr-only"
                  />
                </label>
              </div>

              {/* Play / Volume / Tempo */}
              <div className="flex flex-wrap items-center gap-4">
                <button
                  type="button"
                  onClick={() => toggleDeckPlay(deckId)}
                  className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold whitespace-nowrap transition-colors ${
                    d.isPlaying
                      ? 'bg-amber-600 text-white hover:bg-amber-700'
                      : 'bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white'
                  }`}
                >
                  {d.isPlaying ? (
                    <>
                      <Pause className="h-3.5 w-3.5 fill-current" />
                      <span>Zatrzymaj {deckId}</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-3.5 w-3.5 fill-current" />
                      <span>Graj {deckId}</span>
                    </>
                  )}
                </button>

                <div className="flex-1 min-w-[130px]">
                  <div className="mb-1 flex justify-between text-xs text-slate-500 dark:text-slate-400">
                    <span>Głośność</span>
                    <span className="font-mono tabular-nums">{d.volume}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={d.volume}
                    onChange={(e) => updateDeckVolume(deckId, Number(e.target.value))}
                    className="w-full accent-amber-500 cursor-pointer"
                  />
                </div>

                <div className="flex-1 min-w-[120px]">
                  <div className="mb-1 flex justify-between text-xs text-slate-500 dark:text-slate-400">
                    <span>Tempo</span>
                    <span className="font-mono tabular-nums">{d.tempo.toFixed(2)}x</span>
                  </div>
                  <input
                    type="range"
                    min={0.75}
                    max={1.25}
                    step={0.01}
                    value={d.tempo}
                    onChange={(e) => updateDeckTempo(deckId, Number(e.target.value))}
                    className="w-full accent-amber-500 cursor-pointer"
                  />
                </div>
              </div>

              {/* 3-Band EQ */}
              <div className="grid grid-cols-3 gap-3 border-t border-slate-100 dark:border-slate-800 pt-3">
                <div>
                  <div className="mb-1 flex justify-between text-xs text-slate-500 dark:text-slate-400">
                    <span>Niskie (Bas)</span>
                    <span className="font-mono tabular-nums">{d.eqLow > 0 ? `+${d.eqLow}` : d.eqLow}</span>
                  </div>
                  <input
                    type="range"
                    min={-18}
                    max={12}
                    value={d.eqLow}
                    onChange={(e) => updateDeckEq(deckId, 'low', Number(e.target.value))}
                    className="w-full accent-amber-500 cursor-pointer"
                  />
                </div>
                <div>
                  <div className="mb-1 flex justify-between text-xs text-slate-500 dark:text-slate-400">
                    <span>Średnie</span>
                    <span className="font-mono tabular-nums">{d.eqMid > 0 ? `+${d.eqMid}` : d.eqMid}</span>
                  </div>
                  <input
                    type="range"
                    min={-18}
                    max={12}
                    value={d.eqMid}
                    onChange={(e) => updateDeckEq(deckId, 'mid', Number(e.target.value))}
                    className="w-full accent-amber-500 cursor-pointer"
                  />
                </div>
                <div>
                  <div className="mb-1 flex justify-between text-xs text-slate-500 dark:text-slate-400">
                    <span>Wysokie</span>
                    <span className="font-mono tabular-nums">{d.eqHigh > 0 ? `+${d.eqHigh}` : d.eqHigh}</span>
                  </div>
                  <input
                    type="range"
                    min={-18}
                    max={12}
                    value={d.eqHigh}
                    onChange={(e) => updateDeckEq(deckId, 'high', Number(e.target.value))}
                    className="w-full accent-amber-500 cursor-pointer"
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Master Crossfader A <-> B */}
      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-4 space-y-2.5">
        <div className="flex items-center justify-between text-xs">
          <button
            type="button"
            onClick={() => handleCrossfader(-100)}
            className="font-semibold text-slate-700 dark:text-slate-300 hover:text-amber-600"
          >
            Tylko Deck A
          </button>
          <button
            type="button"
            onClick={() => handleCrossfader(0)}
            className="font-mono tabular-nums font-semibold text-amber-600 dark:text-amber-400 hover:underline"
          >
            Crossfader ({crossfader === 0 ? '50 / 50' : crossfader < 0 ? `A ${Math.abs(crossfader)}%` : `B ${crossfader}%`})
          </button>
          <button
            type="button"
            onClick={() => handleCrossfader(100)}
            className="font-semibold text-slate-700 dark:text-slate-300 hover:text-amber-600"
          >
            Tylko Deck B
          </button>
        </div>
        <input
          type="range"
          min={-100}
          max={100}
          value={crossfader}
          onChange={(e) => handleCrossfader(Number(e.target.value))}
          aria-label="Crossfader między odtwarzaczem A i B"
          className="w-full accent-amber-500 cursor-pointer"
        />
      </div>

      {/* Live Playable Piano Keyboard */}
      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-4 sm:p-5 space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Klawisze na żywo (graj myszką lub klawiaturą A–L, W–P)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Wybierz brzmienie i zagraj własną melodię kolędy lub akompaniament podczas przedstawienia.
            </p>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {INSTRUMENTS.map((inst) => (
              <button
                key={inst.id}
                type="button"
                onClick={() => setInstrument(inst.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                  instrument === inst.id
                    ? 'bg-amber-600 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                {inst.label}
              </button>
            ))}
          </div>
        </div>

        {/* Interactive Piano Keys */}
        <div className="relative overflow-x-auto pb-1 select-none">
          <div className="relative flex h-40 min-w-[620px] rounded-md border border-slate-300 dark:border-slate-700 overflow-hidden bg-slate-200 dark:bg-slate-900">
            {whiteKeys.map((k) => {
              const isDown = pressedNotes.has(k.note);
              return (
                <button
                  key={k.note}
                  type="button"
                  onPointerDown={() => handleNoteDown(k)}
                  onPointerUp={() => handleNoteUp(k)}
                  onPointerLeave={() => handleNoteUp(k)}
                  onPointerCancel={() => handleNoteUp(k)}
                  className={`relative flex-1 flex flex-col items-center justify-end pb-2.5 border-r last:border-r-0 border-slate-300 dark:border-slate-700 transition-colors ${
                    isDown
                      ? 'bg-amber-300 dark:bg-amber-600 text-slate-950 dark:text-white'
                      : 'bg-white hover:bg-slate-50 dark:bg-slate-100 dark:hover:bg-amber-50 text-slate-700'
                  }`}
                >
                  <span className="font-mono text-[11px] font-semibold">{k.note}</span>
                  <span className="font-mono text-[10px] text-slate-400">[{k.keyHint}]</span>
                </button>
              );
            })}

            {blackKeys.map((k) => {
              const isDown = pressedNotes.has(k.note);
              const leftPct = ((k.whiteIndex + 0.68) / whiteKeys.length) * 100;
              const widthPct = (0.64 / whiteKeys.length) * 100;
              return (
                <button
                  key={k.note}
                  type="button"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    handleNoteDown(k);
                  }}
                  onPointerUp={() => handleNoteUp(k)}
                  onPointerLeave={() => handleNoteUp(k)}
                  onPointerCancel={() => handleNoteUp(k)}
                  style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                  className={`absolute top-0 z-10 h-24 rounded-b-md border border-slate-900 flex flex-col items-center justify-end pb-2 transition-colors ${
                    isDown
                      ? 'bg-amber-500 text-white'
                      : 'bg-slate-900 hover:bg-slate-800 text-slate-300'
                  }`}
                >
                  <span className="font-mono text-[10px]">{k.keyHint}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Drum Pads + 8-Step Beat Sequencer */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {/* 8 Live Percussion Pads */}
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-4 sm:p-5 space-y-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Pady rytmiczne na żywo (mysz lub klawisze 1–8)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Uderzaj ręcznie podczas wejść postaci lub akompaniamentu.
            </p>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {DRUM_PADS.map((pad) => {
              const isHit = activeDrumPads.has(pad.id);
              return (
                <button
                  key={pad.id}
                  type="button"
                  onPointerDown={() => triggerPad(pad.id)}
                  className={`relative min-h-[64px] rounded-lg border px-3 py-2 text-xs font-semibold transition-all duration-75 ${
                    isHit
                      ? 'scale-[0.97] border-amber-400 bg-amber-600 text-white shadow-sm'
                      : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-800 dark:text-slate-200 hover:border-amber-500/60'
                  }`}
                >
                  <span
                    className={`absolute top-1.5 right-2 font-mono text-[10px] ${
                      isHit ? 'text-amber-100' : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {pad.keyHint}
                  </span>
                  {pad.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* 8-Step Beat Sequencer */}
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-4 sm:p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Automat rytmiczny w tle
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Ułóż prosty rytm (8 kroków) i uruchom podczas gry na klawiszach.
              </p>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <div className="flex items-center gap-2 text-xs">
                <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                  {bpm} BPM
                </span>
                <input
                  type="range"
                  min={60}
                  max={145}
                  value={bpm}
                  onChange={(e) => setBpm(Number(e.target.value))}
                  aria-label="Tempo automatu rytmicznego"
                  className="w-20 accent-amber-500 cursor-pointer"
                />
              </div>
              <button
                type="button"
                onClick={() => setBeatPlaying((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                  beatPlaying
                    ? 'bg-amber-600 text-white hover:bg-amber-700'
                    : 'bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900'
                }`}
              >
                {beatPlaying ? (
                  <>
                    <Pause className="h-3.5 w-3.5 fill-current" />
                    <span>Stop rytmu</span>
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5 fill-current" />
                    <span>Start rytmu</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="space-y-2">
            {SEQUENCER_LANES.map((lane) => (
              <div key={lane.id} className="flex items-center gap-2">
                <span className="w-16 text-xs font-medium text-slate-600 dark:text-slate-400 shrink-0">
                  {lane.label}
                </span>
                <div className="grid flex-1 grid-cols-8 gap-1.5">
                  {Array.from({ length: 8 }).map((_, stepIdx) => {
                    const active = Boolean(pattern[lane.id]?.[stepIdx]);
                    const isCursor = beatPlaying && currentStep === stepIdx;
                    return (
                      <button
                        key={stepIdx}
                        type="button"
                        onClick={() => toggleStep(lane.id, stepIdx)}
                        aria-label={`${lane.label} krok ${stepIdx + 1}`}
                        className={`h-8 rounded border transition-colors ${
                          active
                            ? isCursor
                              ? 'border-amber-400 bg-amber-500'
                              : 'border-amber-600 bg-amber-600/80'
                            : isCursor
                              ? 'border-slate-400 bg-slate-200 dark:border-slate-500 dark:bg-slate-700'
                              : 'border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-[#0B0F17] hover:border-slate-400'
                        }`}
                      />
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
