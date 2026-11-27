import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Moon,
  Repeat,
  Search,
  SkipForward,
  Square,
  Sun,
  Volume2,
  X,
} from 'lucide-react';
import { ActivePlayback, audioEngine } from './audio/audioEngine';
import { AudioVisualizer } from './components/AudioVisualizer';
import { CuePlaylistView } from './components/CuePlaylistView';
import { DjConsoleView } from './components/DjConsoleView';
import { SoundPad } from './components/SoundPad';
import {
  DEFAULT_CUE_IDS,
  SOUND_CATEGORIES,
  SOUND_EFFECTS,
  SoundCategoryId,
  SoundEffect,
} from './data/sounds';

type WorkspaceTab = 'board' | 'cue' | 'favorites' | 'shortcuts' | 'dj';

interface PlaybackUIState {
  instanceId: string;
  soundId: string;
  title: string;
  number: number;
  startedAt: number;
  durationSec: number;
  loop: boolean;
  stop: (fadeSec?: number) => void;
}

const STORAGE_FAV_KEY = 'jaselka-favorites-v1';
const STORAGE_CUE_KEY = 'jaselka-cue-list-v1';
const STORAGE_THEME_KEY = 'jaselka-theme-v1';

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('board');
  const [selectedCategory, setSelectedCategory] = useState<SoundCategoryId>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyLoopable, setOnlyLoopable] = useState(false);

  const [masterVolume, setMasterVolume] = useState(85);
  const [smoothFadeOut, setSmoothFadeOut] = useState(true);
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_THEME_KEY);
      return saved ? saved === 'dark' : true;
    } catch {
      return true;
    }
  });

  const [favorites, setFavorites] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_FAV_KEY);
      return saved ? (JSON.parse(saved) as string[]) : ['star-appear', 'angel-choir', 'door-knock', 'midnight-bell'];
    } catch {
      return ['star-appear', 'angel-choir', 'door-knock', 'midnight-bell'];
    }
  });

  const [cueIds, setCueIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_CUE_KEY);
      return saved ? (JSON.parse(saved) as string[]) : DEFAULT_CUE_IDS;
    } catch {
      return DEFAULT_CUE_IDS;
    }
  });

  const [currentCueIndex, setCurrentCueIndex] = useState(0);
  const [loopEnabledIds, setLoopEnabledIds] = useState<Set<string>>(() => new Set());
  const [playbacks, setPlaybacks] = useState<PlaybackUIState[]>([]);
  const [nowMs, setNowMs] = useState(() => performance.now());

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const soundById = useMemo(
    () => new Map<string, SoundEffect>(SOUND_EFFECTS.map((s) => [s.id, s])),
    []
  );

  // Sync dark mode class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(STORAGE_THEME_KEY, darkMode ? 'dark' : 'light');
    } catch {
      // ignore storage errors
    }
  }, [darkMode]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_FAV_KEY, JSON.stringify(favorites));
    } catch {
      // ignore
    }
  }, [favorites]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_CUE_KEY, JSON.stringify(cueIds));
    } catch {
      // ignore
    }
  }, [cueIds]);

  useEffect(() => {
    audioEngine.setMasterVolume(masterVolume / 100);
  }, [masterVolume]);

  // Smooth progress bar ticker only while audio is active
  useEffect(() => {
    if (playbacks.length === 0) return;
    const id = window.setInterval(() => {
      setNowMs(performance.now());
    }, 80);
    return () => window.clearInterval(id);
  }, [playbacks.length]);

  const fadeSec = smoothFadeOut ? 1.1 : 0.08;

  const handleStopAll = useCallback(() => {
    audioEngine.stopAll(fadeSec);
    setPlaybacks([]);
  }, [fadeSec]);

  const handleStopSound = useCallback(
    (soundId: string) => {
      setPlaybacks((prev) => {
        prev.filter((p) => p.soundId === soundId).forEach((p) => p.stop(fadeSec));
        return prev.filter((p) => p.soundId !== soundId);
      });
    },
    [fadeSec]
  );

  const handleTriggerSound = useCallback(
    (sound: SoundEffect, loop: boolean) => {
      // Replace any existing instance of the same sound so rapid clicks stay clean
      setPlaybacks((prev) => {
        prev.filter((p) => p.soundId === sound.id).forEach((p) => p.stop(0.06));
        return prev.filter((p) => p.soundId !== sound.id);
      });

      const handle: ActivePlayback = audioEngine.play(sound, {
        loop,
        onEnded: (instanceId) => {
          setPlaybacks((prev) => prev.filter((p) => p.instanceId !== instanceId));
        },
      });

      setNowMs(performance.now());
      setPlaybacks((prev) => [
        ...prev,
        {
          instanceId: handle.instanceId,
          soundId: handle.soundId,
          title: handle.title,
          number: handle.number,
          startedAt: handle.startedAt,
          durationSec: handle.durationSec,
          loop: handle.loop,
          stop: handle.stop,
        },
      ]);
    },
    []
  );

  const handleToggleLoop = useCallback(
    (sound: SoundEffect) => {
      setLoopEnabledIds((prev) => {
        const next = new Set(prev);
        const willLoop = !next.has(sound.id);
        if (willLoop) {
          next.add(sound.id);
        } else {
          next.delete(sound.id);
        }
        // If currently playing, restart with updated loop mode
        const currentlyPlaying = playbacks.some((p) => p.soundId === sound.id);
        if (currentlyPlaying) {
          handleTriggerSound(sound, willLoop);
        }
        return next;
      });
    },
    [handleTriggerSound, playbacks]
  );

  const handleToggleFavorite = useCallback((soundId: string) => {
    setFavorites((prev) =>
      prev.includes(soundId) ? prev.filter((id) => id !== soundId) : [...prev, soundId]
    );
  }, []);

  const handleAddToCue = useCallback((soundId: string) => {
    setCueIds((prev) => [...prev, soundId]);
  }, []);

  const handlePlayCueAt = useCallback(
    (index: number) => {
      const targetId = cueIds[index];
      const sound = targetId ? soundById.get(targetId) : undefined;
      if (!sound) return;
      handleTriggerSound(sound, Boolean(sound.continuous || loopEnabledIds.has(sound.id)));
      setCurrentCueIndex(index + 1 < cueIds.length ? index + 1 : 0);
    },
    [cueIds, handleTriggerSound, loopEnabledIds, soundById]
  );

  const handleNextCue = useCallback(() => {
    if (cueIds.length === 0) return;
    const safeIdx = currentCueIndex < cueIds.length ? currentCueIndex : 0;
    handlePlayCueAt(safeIdx);
  }, [cueIds.length, currentCueIndex, handlePlayCueAt]);

  const handleMoveCue = useCallback((index: number, direction: -1 | 1) => {
    setCueIds((prev) => {
      const target = index + direction;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  }, []);

  const handleRemoveCue = useCallback((index: number) => {
    setCueIds((prev) => prev.filter((_, i) => i !== index));
    setCurrentCueIndex((prev) => (index < prev ? Math.max(0, prev - 1) : prev));
  }, []);

  // Global keyboard shortcuts for stage operation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;

      if (e.key === 'Escape') {
        e.preventDefault();
        handleStopAll();
        return;
      }

      if (isTyping || activeTab === 'dj') return;

      if (e.key === '/') {
        e.preventDefault();
        setActiveTab('board');
        window.setTimeout(() => searchInputRef.current?.focus(), 0);
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        handleStopAll();
        return;
      }

      if (e.key === 'Enter' && (activeTab === 'cue' || e.shiftKey)) {
        e.preventDefault();
        handleNextCue();
        return;
      }

      const shortcutSound = SOUND_EFFECTS.find((s) => s.shortcut === e.key);
      if (shortcutSound) {
        e.preventDefault();
        const isAlreadyPlaying = playbacks.some((p) => p.soundId === shortcutSound.id);
        if (isAlreadyPlaying && shortcutSound.continuous) {
          handleStopSound(shortcutSound.id);
        } else {
          handleTriggerSound(
            shortcutSound,
            Boolean(shortcutSound.continuous || loopEnabledIds.has(shortcutSound.id))
          );
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, handleNextCue, handleStopAll, handleStopSound, handleTriggerSound, loopEnabledIds, playbacks]);

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { all: SOUND_EFFECTS.length };
    for (const s of SOUND_EFFECTS) {
      counts[s.category] = (counts[s.category] ?? 0) + 1;
    }
    return counts;
  }, []);

  const cueCountsBySound = useMemo(() => {
    const map = new Map<string, number>();
    for (const id of cueIds) {
      map.set(id, (map.get(id) ?? 0) + 1);
    }
    return map;
  }, [cueIds]);

  const filteredSounds = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return SOUND_EFFECTS.filter((sound) => {
      if (activeTab === 'favorites' && !favorites.includes(sound.id)) {
        return false;
      }
      if (activeTab === 'board' && selectedCategory !== 'all' && sound.category !== selectedCategory) {
        return false;
      }
      if (onlyLoopable && !sound.loopable) {
        return false;
      }
      if (!q) return true;
      const numStr = String(sound.number).padStart(2, '0');
      return (
        sound.title.toLowerCase().includes(q) ||
        sound.stageCue.toLowerCase().includes(q) ||
        numStr.includes(q) ||
        String(sound.number) === q
      );
    });
  }, [activeTab, favorites, onlyLoopable, searchQuery, selectedCategory]);

  const playingMap = useMemo(() => {
    const map = new Map<string, PlaybackUIState>();
    for (const p of playbacks) {
      map.set(p.soundId, p);
    }
    return map;
  }, [playbacks]);

  const playingSoundIds = useMemo(() => new Set(playbacks.map((p) => p.soundId)), [playbacks]);

  const nextCueSound = useMemo(() => {
    if (cueIds.length === 0) return null;
    const idx = currentCueIndex < cueIds.length ? currentCueIndex : 0;
    return soundById.get(cueIds[idx]) ?? null;
  }, [cueIds, currentCueIndex, soundById]);

  const shortcutSounds = useMemo(() => SOUND_EFFECTS.filter((s) => Boolean(s.shortcut)), []);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 dark:bg-[#0B0F17] dark:text-slate-100">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#0E1420]/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-8 px-4 sm:px-6 py-3.5">
          {/* Zone 1: Single-line Brand Wordmark */}
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('board');
              setSelectedCategory('all');
            }}
            className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
          >
            Konsola Jasełek
          </a>

          {/* Zone 2: 5 concise single-line nav links */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
            <button
              type="button"
              onClick={() => {
                setActiveTab('board');
                setSelectedCategory('all');
              }}
              className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors ${
                activeTab === 'board' && selectedCategory === 'all'
                  ? 'text-amber-600 dark:text-amber-400 border-b-2 border-amber-500'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              Wszystkie ({SOUND_EFFECTS.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('board');
                setSelectedCategory('wejscia');
              }}
              className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors ${
                activeTab === 'board' && selectedCategory === 'wejscia'
                  ? 'text-amber-600 dark:text-amber-400 border-b-2 border-amber-500'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              Wejścia postaci
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('board');
                setSelectedCategory('muzyka');
              }}
              className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors ${
                activeTab === 'board' && selectedCategory === 'muzyka'
                  ? 'text-amber-600 dark:text-amber-400 border-b-2 border-amber-500'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              Muzyka ciągła
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('cue')}
              className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors ${
                activeTab === 'cue'
                  ? 'text-amber-600 dark:text-amber-400 border-b-2 border-amber-500'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              Kolejka scen
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('dj')}
              className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors ${
                activeTab === 'dj'
                  ? 'text-amber-600 dark:text-amber-400 border-b-2 border-amber-500 font-semibold'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              DJ
            </button>
          </nav>

          {/* Zone 3: 1 primary CTA */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={handleStopAll}
              disabled={playbacks.length === 0}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                playbacks.length > 0
                  ? 'bg-red-600 text-white hover:bg-red-700'
                  : 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400 hover:bg-slate-300 dark:hover:bg-slate-700'
              }`}
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              <span>Wycisz wszystko</span>
            </button>
          </div>
        </div>

        {/* Mobile sub-navigation row */}
        <div className="flex md:hidden items-center gap-1 overflow-x-auto border-t border-slate-200 dark:border-slate-800 px-4 py-2 text-xs font-medium">
          <button
            type="button"
            onClick={() => {
              setActiveTab('board');
              setSelectedCategory('all');
            }}
            className={`rounded-md px-3 py-1.5 whitespace-nowrap shrink-0 transition-colors ${
              activeTab === 'board' && selectedCategory === 'all'
                ? 'bg-amber-600 text-white'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            Wszystkie ({SOUND_EFFECTS.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('board');
              setSelectedCategory('wejscia');
            }}
            className={`rounded-md px-3 py-1.5 whitespace-nowrap shrink-0 transition-colors ${
              activeTab === 'board' && selectedCategory === 'wejscia'
                ? 'bg-amber-600 text-white'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            Wejścia postaci
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('board');
              setSelectedCategory('muzyka');
            }}
            className={`rounded-md px-3 py-1.5 whitespace-nowrap shrink-0 transition-colors ${
              activeTab === 'board' && selectedCategory === 'muzyka'
                ? 'bg-amber-600 text-white'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            Muzyka ciągła
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('cue')}
            className={`rounded-md px-3 py-1.5 whitespace-nowrap shrink-0 transition-colors ${
              activeTab === 'cue'
                ? 'bg-amber-600 text-white'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            Kolejka scen
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('dj')}
            className={`rounded-md px-3 py-1.5 whitespace-nowrap shrink-0 transition-colors ${
              activeTab === 'dj'
                ? 'bg-amber-600 text-white'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            DJ
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('favorites')}
            className={`rounded-md px-3 py-1.5 whitespace-nowrap shrink-0 transition-colors ${
              activeTab === 'favorites'
                ? 'bg-amber-600 text-white'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            Ulubione
          </button>
        </div>
      </header>

      {/* Main 1440px Console Workspace */}
      <div className="mx-auto flex w-full max-w-[1440px] flex-1 flex-col lg:flex-row">
        {/* Left Sidebar (272px on desktop) */}
        <aside className="w-full lg:w-[272px] shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1420] p-4 sm:p-5 space-y-6">
          {/* Scene Categories */}
          <div>
            <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2.5">
              Kategorie scen
            </h2>
            <div className="flex lg:flex-col gap-1 overflow-x-auto lg:overflow-visible pb-1 lg:pb-0">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('board');
                  setSelectedCategory('all');
                }}
                className={`flex items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-sm whitespace-nowrap shrink-0 transition-colors ${
                  activeTab === 'board' && selectedCategory === 'all'
                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 font-semibold'
                    : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800/70'
                }`}
              >
                <span>Wszystkie efekty</span>
                <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                  {categoryCounts.all}
                </span>
              </button>

              {SOUND_CATEGORIES.map((cat) => {
                const isSelected = activeTab === 'board' && selectedCategory === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => {
                      setActiveTab('board');
                      setSelectedCategory(cat.id);
                    }}
                    className={`flex items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-sm whitespace-nowrap shrink-0 transition-colors ${
                      isSelected
                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 font-semibold'
                        : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800/70'
                    }`}
                  >
                    <span className="truncate">{cat.shortLabel}</span>
                    <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                      {categoryCounts[cat.id]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <hr className="border-slate-200 dark:border-slate-800" />

          {/* Master Console Controls */}
          <div className="space-y-4">
            <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Sterowanie dźwiękiem
            </h2>

            <div>
              <div className="mb-1.5 flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-300">
                  <Volume2 className="h-3.5 w-3.5 text-amber-500" />
                  <span>Głośność główna</span>
                </span>
                <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                  {masterVolume}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={masterVolume}
                onChange={(e) => setMasterVolume(Number(e.target.value))}
                aria-label="Głośność główna"
                className="w-full accent-amber-500 cursor-pointer"
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Płynne wyciszanie (1.1s)
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={smoothFadeOut}
                onClick={() => setSmoothFadeOut((v) => !v)}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                  smoothFadeOut ? 'bg-amber-600' : 'bg-slate-300 dark:bg-slate-700'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                    smoothFadeOut ? 'translate-x-4.5' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Oświetlenie ekranu
              </span>
              <button
                type="button"
                onClick={() => setDarkMode((d) => !d)}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                {darkMode ? (
                  <>
                    <Moon className="h-3.5 w-3.5" />
                    <span>Kulisy</span>
                  </>
                ) : (
                  <>
                    <Sun className="h-3.5 w-3.5" />
                    <span>Jasny</span>
                  </>
                )}
              </button>
            </div>

            <button
              type="button"
              onClick={() => setActiveTab('favorites')}
              className={`w-full rounded-md border px-3 py-1.5 text-left text-xs font-medium transition-colors flex items-center justify-between ${
                activeTab === 'favorites'
                  ? 'border-amber-500 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <span>Ulubione efekty</span>
              <span className="font-mono tabular-nums">{favorites.length}</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('shortcuts')}
              className={`w-full rounded-md border px-3 py-1.5 text-left text-xs font-medium transition-colors ${
                activeTab === 'shortcuts'
                  ? 'border-amber-500 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              Skróty klawiszowe (1–9, 0, Spacja)
            </button>
          </div>

          <hr className="border-slate-200 dark:border-slate-800" />

          {/* Quick Next Cue Launcher */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-500 dark:text-slate-400">
                Kolejka scenariusza
              </span>
              <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {cueIds.length} scen
              </span>
            </div>

            {nextCueSound ? (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#131A26] p-3 space-y-2.5">
                <div className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                  Następna scena · {String((currentCueIndex % cueIds.length) + 1).padStart(2, '0')}/{String(cueIds.length).padStart(2, '0')}
                </div>
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                  {nextCueSound.title}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleNextCue}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-md bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 transition-colors whitespace-nowrap"
                  >
                    <SkipForward className="h-3.5 w-3.5" />
                    <span>Odtwórz następną</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('cue')}
                    className="rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                  >
                    Lista
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setActiveTab('cue')}
                className="w-full rounded-md border border-dashed border-slate-300 dark:border-slate-700 px-3 py-2 text-xs text-slate-600 dark:text-slate-400 hover:border-amber-500 hover:text-amber-600 transition-colors"
              >
                Brak scen w kolejce — otwórz listę
              </button>
            )}
          </div>
        </aside>

        {/* Main Viewport */}
        <main className="flex-1 p-4 sm:p-6 space-y-6">
          {/* Active Output Monitor & Search Toolbar */}
          <div className="flex flex-col gap-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-1 flex-wrap items-center gap-2.5">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    if (activeTab === 'cue' || activeTab === 'shortcuts') {
                      setActiveTab('board');
                    }
                  }}
                  placeholder="Szukaj efektu (np. wejście diabła, anioł, muzyka, 14)..."
                  className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] py-2 pl-9 pr-8 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-amber-500 focus:outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Wyczyść wyszukiwanie"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => setOnlyLoopable((v) => !v)}
                aria-pressed={onlyLoopable}
                className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-2 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  onlyLoopable
                    ? 'border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Repeat className="h-3.5 w-3.5" />
                <span>Muzyka i tła ciągłe</span>
              </button>
            </div>

            <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
              <div className="text-right text-xs">
                {playbacks.length > 0 ? (
                  <div className="font-medium text-amber-600 dark:text-amber-400">
                    Aktywne: <span className="font-mono tabular-nums">{playbacks.length}</span>
                    {playbacks[0] ? ` · #${String(playbacks[0].number).padStart(2, '0')}` : ''}
                  </div>
                ) : (
                  <div className="text-slate-500 dark:text-slate-400">Gotowe na scenę</div>
                )}
              </div>
              <AudioVisualizer isPlaying={playbacks.length > 0} />
            </div>
          </div>

          {/* Active Now Strip (only shown while sounds are playing) */}
          {playbacks.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-50/70 dark:bg-amber-950/20 px-4 py-2.5 text-xs">
              <span className="font-semibold text-amber-800 dark:text-amber-300">
                Teraz gra (kliknij aby zatrzymać):
              </span>
              {playbacks.map((p) => {
                const elapsedSec = Math.max(0, (nowMs - p.startedAt) / 1000);
                const mins = Math.floor(elapsedSec / 60);
                const secs = Math.floor(elapsedSec % 60);
                const timeLabel = p.loop
                  ? `${mins}:${String(secs).padStart(2, '0')} · ciągła`
                  : `${elapsedSec.toFixed(1)}s`;
                return (
                  <button
                    key={p.instanceId}
                    type="button"
                    onClick={() => handleStopSound(p.soundId)}
                    className="inline-flex items-center gap-2 rounded border border-amber-500/40 bg-white dark:bg-[#131A26] px-2.5 py-1 font-medium text-slate-800 dark:text-slate-200 hover:border-red-500 hover:text-red-600 dark:hover:text-red-400 transition-colors"
                  >
                    <span className="font-mono tabular-nums text-amber-600 dark:text-amber-400">
                      #{String(p.number).padStart(2, '0')}
                    </span>
                    <span className="max-w-[210px] truncate">{p.title}</span>
                    <span className="font-mono tabular-nums text-slate-400">
                      {timeLabel}
                    </span>
                    <Square className="h-3 w-3 fill-current" />
                  </button>
                );
              })}
            </div>
          )}

          {/* Active Workspace View */}
          {activeTab === 'dj' ? (
            <DjConsoleView />
          ) : activeTab === 'cue' ? (
            <CuePlaylistView
              cueIds={cueIds}
              currentCueIndex={currentCueIndex}
              playingSoundIds={playingSoundIds}
              onPlayCueAt={handlePlayCueAt}
              onStopSound={handleStopSound}
              onNextCue={handleNextCue}
              onMoveCue={handleMoveCue}
              onRemoveCue={handleRemoveCue}
              onClearCues={() => {
                setCueIds([]);
                setCurrentCueIndex(0);
              }}
              onResetDefaultCues={() => {
                setCueIds(DEFAULT_CUE_IDS);
                setCurrentCueIndex(0);
              }}
              onBackToBoard={() => setActiveTab('board')}
            />
          ) : activeTab === 'shortcuts' ? (
            <section className="space-y-6">
              <div className="border-b border-slate-200 dark:border-slate-800 pb-4">
                <h2 className="font-display text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                  Skróty klawiszowe i obsługa na żywo
                </h2>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                  Wszystkie {SOUND_EFFECTS.length} efektów i ciągłych podkładów muzycznych jest generowanych na żywo przez silnik Web Audio — konsola działa bez internetu w każdej sali.
                </p>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-5 space-y-3">
                  <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Sterowanie ogólne
                  </h3>
                  <dl className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                    <div className="flex items-center justify-between py-2.5">
                      <dt className="text-slate-600 dark:text-slate-400">Wycisz wszystkie dźwięki</dt>
                      <dd className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">Spacja / Esc</dd>
                    </div>
                    <div className="flex items-center justify-between py-2.5">
                      <dt className="text-slate-600 dark:text-slate-400">Następna scena z kolejki</dt>
                      <dd className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">Shift + Enter</dd>
                    </div>
                    <div className="flex items-center justify-between py-2.5">
                      <dt className="text-slate-600 dark:text-slate-400">Szybkie wyszukiwanie efektu</dt>
                      <dd className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">/</dd>
                    </div>
                  </dl>
                </div>

                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-5 space-y-3">
                  <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    10 szybkich klawiszy (1–9, 0)
                  </h3>
                  <dl className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                    {shortcutSounds.map((s) => (
                      <div key={s.id} className="flex items-center justify-between gap-4 py-2">
                        <dt className="truncate text-slate-700 dark:text-slate-300">
                          <span className="font-mono text-xs text-slate-400 mr-2">
                            #{String(s.number).padStart(2, '0')}
                          </span>
                          {s.title}
                        </dt>
                        <dd className="font-mono text-xs font-semibold text-amber-600 dark:text-amber-400 shrink-0">
                          [{s.shortcut}]
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              </div>
            </section>
          ) : (
            <section className="space-y-4">
              {/* Section Heading */}
              <div className="flex flex-wrap items-baseline justify-between gap-3">
                <div>
                  <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100 text-balance">
                    {activeTab === 'favorites'
                      ? 'Ulubione efekty na jasełka'
                      : selectedCategory === 'all'
                        ? 'Wszystkie efekty i muzyka do jasełek'
                        : SOUND_CATEGORIES.find((c) => c.id === selectedCategory)?.label}
                  </h1>
                  <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                    {activeTab === 'favorites'
                      ? 'Wybrane dźwięki oznaczone gwiazdką do szybkiego dostępu.'
                      : selectedCategory === 'all'
                        ? 'Efekty jednorazowe, wejścia postaci oraz muzyki ciągłe w tle (puszczasz i sam zatrzymujesz).'
                        : SOUND_CATEGORIES.find((c) => c.id === selectedCategory)?.description}
                  </p>
                </div>

                <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  Wyświetlono: {filteredSounds.length} / {SOUND_EFFECTS.length}
                </div>
              </div>

              {filteredSounds.length === 0 ? (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-10 text-center">
                  <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    {activeTab === 'favorites'
                      ? 'Brak ulubionych efektów'
                      : 'Nie znaleziono pasujących efektów'}
                  </h3>
                  <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
                    {activeTab === 'favorites'
                      ? 'Kliknij ikonę gwiazdki na dowolnym efekcie, aby przypiąć go do ulubionych.'
                      : 'Zmień frazę wyszukiwania lub wyłącz aktywne filtry kategorii.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setOnlyLoopable(false);
                      setSelectedCategory('all');
                      setActiveTab('board');
                    }}
                    className="mt-4 rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-700 transition-colors"
                  >
                    Pokaż wszystkie ({SOUND_EFFECTS.length})
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
                  {filteredSounds.map((sound) => {
                    const active = playingMap.get(sound.id);
                    const elapsedSec = active ? Math.max(0, (nowMs - active.startedAt) / 1000) : 0;
                    const progress = active ? elapsedSec / active.durationSec : 0;
                    return (
                      <SoundPad
                        key={sound.id}
                        sound={sound}
                        isPlaying={Boolean(active)}
                        isLoopActive={loopEnabledIds.has(sound.id)}
                        isFavorite={favorites.includes(sound.id)}
                        inCueCount={cueCountsBySound.get(sound.id) ?? 0}
                        progress={progress}
                        elapsedSec={elapsedSec}
                        onTrigger={handleTriggerSound}
                        onStopSound={handleStopSound}
                        onToggleLoop={handleToggleLoop}
                        onToggleFavorite={handleToggleFavorite}
                        onAddToCue={handleAddToCue}
                      />
                    );
                  })}
                </div>
              )}
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
