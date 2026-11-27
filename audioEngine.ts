import { SoundEffect } from '../data/sounds';

export interface ActivePlayback {
  instanceId: string;
  soundId: string;
  title: string;
  number: number;
  startedAt: number;
  durationSec: number;
  loop: boolean;
  stop: (fadeSec?: number) => void;
}

export type DjInstrument = 'bells' | 'harp' | 'organ' | 'flute' | 'brass' | 'strings';
export type DjPercussionId =
  | 'kick'
  | 'snare'
  | 'hihat'
  | 'sleigh'
  | 'clap'
  | 'triangle'
  | 'gong'
  | 'fanfare_hit';

export type DeckId = 'A' | 'B';

interface DeckAudioNodes {
  eqLow: BiquadFilterNode;
  eqMid: BiquadFilterNode;
  eqHigh: BiquadFilterNode;
  deckGain: GainNode;
  crossfadeGain: GainNode;
}

interface DeckPlaybackState {
  isPlaying: boolean;
  sourceType: 'synth' | 'file';
  synthId?: string;
  durationSec: number;
  buffer?: AudioBuffer;
  bufferSource?: AudioBufferSourceNode;
  loopTimer?: number | null;
  cleanups: Array<() => void>;
  volume: number;
  tempo: number;
  eqLow: number;
  eqMid: number;
  eqHigh: number;
}

type CleanupFn = () => void;

class JaselkaAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private analyser: AnalyserNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbSend: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private brightNoiseBuffer: AudioBuffer | null = null;
  private percussionDriveCurve: Float32Array<ArrayBuffer> | null = null;
  private masterVolume = 0.85;
  private activePlaybacks = new Map<string, ActivePlayback>();

  // Live keyboard sustained notes
  private activeLiveNotes = new Map<string, { stop: () => void }>();

  // DJ Decks A & B
  private deckNodes: Record<DeckId, DeckAudioNodes | null> = { A: null, B: null };
  private deckState: Record<DeckId, DeckPlaybackState> = {
    A: {
      isPlaying: false,
      sourceType: 'synth',
      durationSec: 8,
      cleanups: [],
      volume: 0.85,
      tempo: 1.0,
      eqLow: 0,
      eqMid: 0,
      eqHigh: 0,
    },
    B: {
      isPlaying: false,
      sourceType: 'synth',
      durationSec: 8,
      cleanups: [],
      volume: 0.85,
      tempo: 1.0,
      eqLow: 0,
      eqMid: 0,
      eqHigh: 0,
    },
  };
  private crossfader = 0; // -1 (full A) to +1 (full B)

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.masterVolume;

      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -14;
      this.compressor.knee.value = 18;
      this.compressor.ratio.value = 4.5;
      this.compressor.attack.value = 0.004;
      this.compressor.release.value = 0.22;

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.8;

      this.masterGain.connect(this.compressor);
      this.compressor.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);

      this.reverbNode = this.createWarmHallReverb(this.ctx, 2.7, 2.8);
      this.reverbSend = this.ctx.createGain();
      this.reverbSend.gain.value = 0.38;
      this.reverbSend.connect(this.reverbNode);
      this.reverbNode.connect(this.masterGain);

      this.noiseBuffer = this.createOrganicNoiseBuffer(this.ctx, 6);
      this.brightNoiseBuffer = this.createBrightNoiseBuffer(this.ctx, 3);
      this.percussionDriveCurve = this.createWarmDriveCurve(1.65);
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }

    return this.ctx;
  }

  private ensureDeckNodes(deck: DeckId): DeckAudioNodes {
    const ctx = this.ensureContext();
    const existing = this.deckNodes[deck];
    if (existing) return existing;

    const eqLow = ctx.createBiquadFilter();
    eqLow.type = 'lowshelf';
    eqLow.frequency.value = 240;
    eqLow.gain.value = this.deckState[deck].eqLow;

    const eqMid = ctx.createBiquadFilter();
    eqMid.type = 'peaking';
    eqMid.frequency.value = 1000;
    eqMid.Q.value = 1.0;
    eqMid.gain.value = this.deckState[deck].eqMid;

    const eqHigh = ctx.createBiquadFilter();
    eqHigh.type = 'highshelf';
    eqHigh.frequency.value = 3400;
    eqHigh.gain.value = this.deckState[deck].eqHigh;

    const deckGain = ctx.createGain();
    deckGain.gain.value = this.deckState[deck].volume;

    const crossfadeGain = ctx.createGain();
    crossfadeGain.gain.value = this.computeCrossfadeGain(deck, this.crossfader);

    eqLow.connect(eqMid);
    eqMid.connect(eqHigh);
    eqHigh.connect(deckGain);
    deckGain.connect(crossfadeGain);
    crossfadeGain.connect(this.masterGain!);

    const nodes = { eqLow, eqMid, eqHigh, deckGain, crossfadeGain };
    this.deckNodes[deck] = nodes;
    return nodes;
  }

  private computeCrossfadeGain(deck: DeckId, xfade: number): number {
    // Equal-power crossfade: xfade in [-1, 1]
    const norm = (xfade + 1) / 2; // 0 (A) to 1 (B)
    return deck === 'A' ? Math.cos(norm * Math.PI * 0.5) : Math.sin(norm * Math.PI * 0.5);
  }

  public setCrossfader(value: number) {
    this.crossfader = Math.max(-1, Math.min(1, value));
    if (!this.ctx) return;
    (['A', 'B'] as DeckId[]).forEach((deck) => {
      const nodes = this.deckNodes[deck];
      if (nodes && this.ctx) {
        nodes.crossfadeGain.gain.setTargetAtTime(
          this.computeCrossfadeGain(deck, this.crossfader),
          this.ctx.currentTime,
          0.02
        );
      }
    });
  }

  public setDeckVolume(deck: DeckId, vol: number) {
    const clamped = Math.max(0, Math.min(1, vol));
    this.deckState[deck].volume = clamped;
    const nodes = this.deckNodes[deck];
    if (nodes && this.ctx) {
      nodes.deckGain.gain.setTargetAtTime(clamped, this.ctx.currentTime, 0.02);
    }
  }

  public setDeckEq(deck: DeckId, band: 'low' | 'mid' | 'high', db: number) {
    const clamped = Math.max(-18, Math.min(12, db));
    if (band === 'low') this.deckState[deck].eqLow = clamped;
    if (band === 'mid') this.deckState[deck].eqMid = clamped;
    if (band === 'high') this.deckState[deck].eqHigh = clamped;

    const nodes = this.deckNodes[deck];
    if (nodes && this.ctx) {
      const filter = band === 'low' ? nodes.eqLow : band === 'mid' ? nodes.eqMid : nodes.eqHigh;
      filter.gain.setTargetAtTime(clamped, this.ctx.currentTime, 0.02);
    }
  }

  public setDeckTempo(deck: DeckId, tempo: number) {
    const clamped = Math.max(0.7, Math.min(1.35, tempo));
    this.deckState[deck].tempo = clamped;
    const src = this.deckState[deck].bufferSource;
    if (src && this.ctx) {
      src.playbackRate.setTargetAtTime(clamped, this.ctx.currentTime, 0.03);
    }
  }

  public async decodeAudioFile(file: File): Promise<AudioBuffer> {
    const ctx = this.ensureContext();
    const arrayBuffer = await file.arrayBuffer();
    return await ctx.decodeAudioData(arrayBuffer);
  }

  public startDeck(
    deck: DeckId,
    track:
      | { sourceType: 'synth'; synthId: string; durationSec: number }
      | { sourceType: 'file'; buffer: AudioBuffer }
  ) {
    this.stopDeck(deck);
    const ctx = this.ensureContext();
    const nodes = this.ensureDeckNodes(deck);
    const state = this.deckState[deck];

    state.isPlaying = true;
    state.sourceType = track.sourceType;
    state.cleanups = [];

    if (track.sourceType === 'file') {
      state.buffer = track.buffer;
      state.durationSec = track.buffer.duration;
      const src = ctx.createBufferSource();
      src.buffer = track.buffer;
      src.loop = true;
      src.playbackRate.value = state.tempo;
      src.connect(nodes.eqLow);
      src.start(ctx.currentTime + 0.02);
      state.bufferSource = src;
    } else {
      state.synthId = track.synthId;
      state.durationSec = track.durationSec;

      const wet = ctx.createGain();
      wet.gain.value = 0.45;
      nodes.eqHigh.connect(wet);
      wet.connect(this.reverbSend!);
      state.cleanups.push(() => {
        try {
          nodes.eqHigh.disconnect(wet);
          wet.disconnect();
        } catch {
          // ignore
        }
      });

      let nextAt = ctx.currentTime + 0.02;
      const scheduleNext = (startTime: number) => {
        if (!this.deckState[deck].isPlaying) return;
        const cycleCleanup = this.synthesize(ctx, track.synthId, nodes.eqLow, wet, startTime);
        state.cleanups.push(cycleCleanup);

        const scaledDuration = track.durationSec / Math.max(0.7, state.tempo);
        nextAt = startTime + scaledDuration;
        const ms = Math.max(120, (nextAt - ctx.currentTime - 0.18) * 1000);
        state.loopTimer = window.setTimeout(() => scheduleNext(nextAt), ms);
      };
      scheduleNext(nextAt);
    }
  }

  public stopDeck(deck: DeckId) {
    const state = this.deckState[deck];
    state.isPlaying = false;
    if (state.loopTimer !== null && state.loopTimer !== undefined) {
      window.clearTimeout(state.loopTimer);
      state.loopTimer = null;
    }
    if (state.bufferSource) {
      try {
        state.bufferSource.stop();
        state.bufferSource.disconnect();
      } catch {
        // ignore
      }
      state.bufferSource = undefined;
    }
    state.cleanups.forEach((fn) => {
      try {
        fn();
      } catch {
        // ignore
      }
    });
    state.cleanups = [];
  }

  // ==================== DJ LIVE INSTRUMENT KEYBOARD ====================

  public startLiveNote(noteKey: string, instrument: DjInstrument, freq: number) {
    this.stopLiveNote(noteKey);
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const noteGain = ctx.createGain();
    noteGain.gain.setValueAtTime(0.0001, now);
    noteGain.connect(this.masterGain!);

    const wetGain = ctx.createGain();
    wetGain.gain.value = 0.45;
    noteGain.connect(wetGain);
    wetGain.connect(this.reverbSend!);

    const stoppables: Array<{ stop: () => void }> = [];
    let released = false;

    if (instrument === 'organ') {
      noteGain.gain.linearRampToValueAtTime(0.22, now + 0.035);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = Math.min(4800, freq * 5.2);
      lp.connect(noteGain);
      [0.5, 1, 2].forEach((mult, i) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = i === 1 ? 'sawtooth' : 'triangle';
        osc.frequency.setValueAtTime(freq * mult, now);
        g.gain.value = i === 1 ? 0.4 : 0.35;
        osc.connect(g);
        g.connect(lp);
        osc.start(now);
        stoppables.push(osc);
      });
    } else if (instrument === 'strings') {
      noteGain.gain.linearRampToValueAtTime(0.18, now + 0.16);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(freq * 1.4, now);
      lp.frequency.linearRampToValueAtTime(Math.min(5000, freq * 3.8), now + 0.28);
      lp.connect(noteGain);
      [-6, 0, 6].forEach((det) => {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(freq, now);
        osc.detune.setValueAtTime(det, now);
        osc.connect(lp);
        osc.start(now);
        stoppables.push(osc);
      });
    } else if (instrument === 'flute') {
      noteGain.gain.linearRampToValueAtTime(0.24, now + 0.055);
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq * 0.98, now);
      osc.frequency.exponentialRampToValueAtTime(freq, now + 0.04);
      const tri = ctx.createOscillator();
      const triG = ctx.createGain();
      tri.type = 'triangle';
      tri.frequency.setValueAtTime(freq, now);
      triG.gain.value = 0.2;
      osc.connect(noteGain);
      tri.connect(triG);
      triG.connect(noteGain);
      osc.start(now);
      tri.start(now);
      stoppables.push(osc, tri);
    } else if (instrument === 'brass') {
      noteGain.gain.linearRampToValueAtTime(0.22, now + 0.045);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.Q.value = 1.6;
      lp.frequency.setValueAtTime(freq * 1.2, now);
      lp.frequency.exponentialRampToValueAtTime(Math.min(5500, freq * 5.2), now + 0.09);
      lp.connect(noteGain);
      [-4, 4].forEach((det) => {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(freq * 0.985, now);
        osc.frequency.exponentialRampToValueAtTime(freq, now + 0.045);
        osc.detune.setValueAtTime(det, now);
        osc.connect(lp);
        osc.start(now);
        stoppables.push(osc);
      });
    } else if (instrument === 'harp') {
      noteGain.gain.linearRampToValueAtTime(0.26, now + 0.008);
      noteGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.9);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(Math.min(8000, freq * 7), now);
      lp.frequency.exponentialRampToValueAtTime(Math.max(240, freq * 1.4), now + 0.6);
      lp.connect(noteGain);
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now);
      osc.connect(lp);
      osc.start(now);
      osc.stop(now + 1.95);
      stoppables.push(osc);
    } else {
      // bells / music box
      noteGain.gain.linearRampToValueAtTime(0.24, now + 0.005);
      noteGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.6);
      [1, 2.0, 2.756].forEach((ratio, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq * ratio, now);
        g.gain.value = idx === 0 ? 1 : idx === 1 ? 0.35 : 0.14;
        osc.connect(g);
        g.connect(noteGain);
        osc.start(now);
        osc.stop(now + 1.65);
        stoppables.push(osc);
      });
    }

    const releaseTime = instrument === 'bells' || instrument === 'harp' ? 0.25 : 0.18;
    const stop = () => {
      if (released) return;
      released = true;
      const t = ctx.currentTime;
      noteGain.gain.cancelScheduledValues(t);
      noteGain.gain.setValueAtTime(Math.max(0.0001, noteGain.gain.value), t);
      noteGain.gain.exponentialRampToValueAtTime(0.0001, t + releaseTime);
      window.setTimeout(() => {
        stoppables.forEach((n) => {
          try {
            n.stop();
          } catch {
            // ignore
          }
        });
        try {
          noteGain.disconnect();
          wetGain.disconnect();
        } catch {
          // ignore
        }
      }, releaseTime * 1000 + 50);
      this.activeLiveNotes.delete(noteKey);
    };

    this.activeLiveNotes.set(noteKey, { stop });
  }

  public stopLiveNote(noteKey: string) {
    const existing = this.activeLiveNotes.get(noteKey);
    if (existing) {
      existing.stop();
    }
  }

  // ==================== DJ PERCUSSION & LIVE BEAT PADS ====================

  private createWarmDriveCurve(drive = 1.65): Float32Array<ArrayBuffer> {
    const samples = 1024;
    const curve = new Float32Array(new ArrayBuffer(samples * 4));
    const norm = Math.tanh(drive);
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / (samples - 1) - 1;
      curve[i] = Math.tanh(x * drive) / norm;
    }
    return curve;
  }

  private createBrightNoiseBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      let prev = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        // Slight high-clarity tilt without harsh aliasing spikes
        const crisp = white - prev * 0.18;
        prev = white;
        data[i] = Math.max(-1, Math.min(1, crisp * 0.72));
      }
    }
    return buffer;
  }

  private createBrightNoiseSource(ctx: AudioContext, loop = true): AudioBufferSourceNode {
    const src = ctx.createBufferSource();
    src.buffer = this.brightNoiseBuffer || this.noiseBuffer!;
    src.loop = loop;
    return src;
  }

  public playDjPercussion(padId: DjPercussionId) {
    const ctx = this.ensureContext();
    const t = ctx.currentTime;

    const bus = ctx.createGain();
    bus.gain.value = 1.32;

    // Gentle analog soft-clipper for warmer transients & higher perceived loudness
    const shaper = ctx.createWaveShaper();
    shaper.curve = this.percussionDriveCurve;
    shaper.oversample = '2x';

    const outGain = ctx.createGain();
    outGain.gain.value = 1.08;

    bus.connect(shaper);
    shaper.connect(outGain);
    outGain.connect(this.masterGain!);

    const wetAmounts: Record<DjPercussionId, number> = {
      kick: 0.14,
      snare: 0.28,
      hihat: 0.18,
      sleigh: 0.3,
      clap: 0.36,
      triangle: 0.42,
      gong: 0.56,
      fanfare_hit: 0.45,
    };

    const wet = ctx.createGain();
    wet.gain.value = wetAmounts[padId];
    outGain.connect(wet);
    wet.connect(this.reverbSend!);

    let cleanupDelayMs = 900;

    switch (padId) {
      case 'kick': {
        cleanupDelayMs = 600;
        // 1) Deep concert/folk drum membrane pitch sweep (150 -> 54 -> 43 Hz)
        const bodyOsc = ctx.createOscillator();
        const bodyGain = ctx.createGain();
        bodyOsc.type = 'sine';
        bodyOsc.frequency.setValueAtTime(155, t);
        bodyOsc.frequency.exponentialRampToValueAtTime(54, t + 0.048);
        bodyOsc.frequency.exponentialRampToValueAtTime(43, t + 0.38);
        bodyGain.gain.setValueAtTime(0.0001, t);
        bodyGain.gain.linearRampToValueAtTime(0.95, t + 0.003);
        bodyGain.gain.exponentialRampToValueAtTime(0.28, t + 0.12);
        bodyGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
        bodyOsc.connect(bodyGain);
        bodyGain.connect(bus);
        bodyOsc.start(t);
        bodyOsc.stop(t + 0.45);

        // 2) Warm upper shell resonance (adds weight on small speakers)
        const shellOsc = ctx.createOscillator();
        const shellLp = ctx.createBiquadFilter();
        const shellGain = ctx.createGain();
        shellOsc.type = 'triangle';
        shellOsc.frequency.setValueAtTime(215, t);
        shellOsc.frequency.exponentialRampToValueAtTime(86, t + 0.11);
        shellLp.type = 'lowpass';
        shellLp.frequency.value = 380;
        shellGain.gain.setValueAtTime(0.0001, t);
        shellGain.gain.linearRampToValueAtTime(0.38, t + 0.002);
        shellGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
        shellOsc.connect(shellLp);
        shellLp.connect(shellGain);
        shellGain.connect(bus);
        shellOsc.start(t);
        shellOsc.stop(t + 0.17);

        // 3) Felt mallet / beater skin transient
        const beater = this.createBrightNoiseSource(ctx);
        const beaterBp = ctx.createBiquadFilter();
        const beaterGain = ctx.createGain();
        beaterBp.type = 'bandpass';
        beaterBp.frequency.value = 1150;
        beaterBp.Q.value = 1.0;
        beaterGain.gain.setValueAtTime(0.58, t);
        beaterGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.022);
        beater.connect(beaterBp);
        beaterBp.connect(beaterGain);
        beaterGain.connect(bus);
        beater.start(t);
        beater.stop(t + 0.035);
        break;
      }

      case 'snare': {
        cleanupDelayMs = 500;
        // 1) Coupled drumhead modes (fundamental + upper overtone)
        this.playTone(ctx, bus, 232, t, 0.15, 'triangle', 0.56, 0.002, 158);
        this.playTone(ctx, bus, 358, t, 0.095, 'sine', 0.3, 0.002, 272);

        // 2) Crisp drumstick impact on top skin
        const stick = this.createBrightNoiseSource(ctx);
        const stickBp = ctx.createBiquadFilter();
        const stickGain = ctx.createGain();
        stickBp.type = 'bandpass';
        stickBp.frequency.value = 2850;
        stickBp.Q.value = 1.1;
        stickGain.gain.setValueAtTime(0.68, t);
        stickGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.026);
        stick.connect(stickBp);
        stickBp.connect(stickGain);
        stickGain.connect(bus);
        stick.start(t);
        stick.stop(t + 0.04);

        // 3) Lower snare wire rattle body
        const wireLow = this.createBrightNoiseSource(ctx);
        const wireBp = ctx.createBiquadFilter();
        const wireLowGain = ctx.createGain();
        wireBp.type = 'bandpass';
        wireBp.frequency.value = 1750;
        wireBp.Q.value = 0.85;
        wireLowGain.gain.setValueAtTime(0.0001, t);
        wireLowGain.gain.linearRampToValueAtTime(0.66, t + 0.004);
        wireLowGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.21);
        wireLow.connect(wireBp);
        wireBp.connect(wireLowGain);
        wireLowGain.connect(bus);
        wireLow.start(t);
        wireLow.stop(t + 0.24);

        // 4) Crisp high snare wire sizzle
        const wireHi = this.createBrightNoiseSource(ctx);
        const wireHp = ctx.createBiquadFilter();
        const wireLp = ctx.createBiquadFilter();
        const wireHiGain = ctx.createGain();
        wireHp.type = 'highpass';
        wireHp.frequency.value = 4100;
        wireLp.type = 'lowpass';
        wireLp.frequency.value = 11500;
        wireHiGain.gain.setValueAtTime(0.0001, t);
        wireHiGain.gain.linearRampToValueAtTime(0.56, t + 0.003);
        wireHiGain.gain.exponentialRampToValueAtTime(0.08, t + 0.09);
        wireHiGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
        wireHi.connect(wireHp);
        wireHp.connect(wireLp);
        wireLp.connect(wireHiGain);
        wireHiGain.connect(bus);
        wireHi.start(t);
        wireHi.stop(t + 0.28);
        break;
      }

      case 'hihat': {
        cleanupDelayMs = 400;
        // 1) Inharmonic bronze cymbal modal cluster (classic metallic square network)
        const metalSum = ctx.createGain();
        const metalBp = ctx.createBiquadFilter();
        const metalHp = ctx.createBiquadFilter();
        const metalEnv = ctx.createGain();

        metalBp.type = 'bandpass';
        metalBp.frequency.value = 7600;
        metalBp.Q.value = 0.95;

        metalHp.type = 'highpass';
        metalHp.frequency.value = 5100;

        metalEnv.gain.setValueAtTime(0.0001, t);
        metalEnv.gain.linearRampToValueAtTime(0.58, t + 0.002);
        metalEnv.gain.exponentialRampToValueAtTime(0.08, t + 0.055);
        metalEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);

        metalSum.connect(metalBp);
        metalBp.connect(metalHp);
        metalHp.connect(metalEnv);
        metalEnv.connect(bus);

        [245, 362, 439, 618, 643, 952].forEach((freq) => {
          const osc = ctx.createOscillator();
          osc.type = 'square';
          osc.frequency.setValueAtTime(freq, t);
          osc.connect(metalSum);
          osc.start(t);
          osc.stop(t + 0.18);
        });

        // 2) Crisp bronze air & stick tip tick
        const air = this.createBrightNoiseSource(ctx);
        const airHp = ctx.createBiquadFilter();
        const airGain = ctx.createGain();
        airHp.type = 'highpass';
        airHp.frequency.value = 6400;
        airGain.gain.setValueAtTime(0.0001, t);
        airGain.gain.linearRampToValueAtTime(0.48, t + 0.002);
        airGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
        air.connect(airHp);
        airHp.connect(airGain);
        airGain.connect(bus);
        air.start(t);
        air.stop(t + 0.15);
        break;
      }

      case 'sleigh': {
        cleanupDelayMs = 600;
        // Staggered brass jingle spheres rattling on a leather strap
        const jingleOffsets = [0, 0.011, 0.022, 0.035, 0.049, 0.063, 0.077];
        const baseFreqs = [2680, 3140, 3590, 4120, 2910, 3840, 4460];

        jingleOffsets.forEach((offset, idx) => {
          const st = t + offset;
          const base = baseFreqs[idx] + (Math.random() - 0.5) * 110;
          const amp = idx === 2 || idx === 4 ? 0.18 : 0.13;
          const ringDur = 0.18 + (idx % 3) * 0.035;

          // Brass bell inharmonic partials
          this.playTone(ctx, bus, base, st, ringDur, 'sine', amp, 0.002);
          this.playTone(ctx, bus, base * 1.53, st, ringDur * 0.72, 'sine', amp * 0.62, 0.002);
          this.playTone(ctx, bus, base * 2.27, st, ringDur * 0.48, 'sine', amp * 0.34, 0.002);

          // Tiny metal sphere impact click
          const clink = this.createBrightNoiseSource(ctx);
          const clinkBp = ctx.createBiquadFilter();
          const clinkGain = ctx.createGain();
          clinkBp.type = 'bandpass';
          clinkBp.frequency.value = 5800 + idx * 240;
          clinkBp.Q.value = 2.4;
          clinkGain.gain.setValueAtTime(0.24, st);
          clinkGain.gain.exponentialRampToValueAtTime(0.0001, st + 0.022);
          clink.connect(clinkBp);
          clinkBp.connect(clinkGain);
          clinkGain.connect(bus);
          clink.start(st);
          clink.stop(st + 0.032);
        });

        // Subtle leather strap & metallic shake noise bed
        const shake = this.createBrightNoiseSource(ctx);
        const shakeBp = ctx.createBiquadFilter();
        const shakeGain = ctx.createGain();
        shakeBp.type = 'bandpass';
        shakeBp.frequency.value = 4900;
        shakeBp.Q.value = 1.1;
        shakeGain.gain.setValueAtTime(0.0001, t);
        shakeGain.gain.linearRampToValueAtTime(0.32, t + 0.035);
        shakeGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.17);
        shake.connect(shakeBp);
        shakeBp.connect(shakeGain);
        shakeGain.connect(bus);
        shake.start(t);
        shake.stop(t + 0.2);
        break;
      }

      case 'clap': {
        cleanupDelayMs = 550;
        // 1) Physical palm-cavity air pop
        this.playTone(ctx, bus, 255, t + 0.006, 0.045, 'triangle', 0.32, 0.002, 125);

        // 2) Rapid multi-hand micro-flam slaps
        const slaps = [
          { offset: 0.0, freq: 1080, dur: 0.028, gain: 0.56 },
          { offset: 0.009, freq: 1380, dur: 0.028, gain: 0.52 },
          { offset: 0.019, freq: 1680, dur: 0.03, gain: 0.58 },
          { offset: 0.031, freq: 1980, dur: 0.032, gain: 0.54 },
          { offset: 0.043, freq: 1260, dur: 0.19, gain: 0.62 },
        ];
        slaps.forEach((s, idx) => {
          const st = t + s.offset;
          const src = this.createBrightNoiseSource(ctx);
          const bp = ctx.createBiquadFilter();
          const hp = ctx.createBiquadFilter();
          const g = ctx.createGain();

          bp.type = 'bandpass';
          bp.frequency.value = s.freq;
          bp.Q.value = idx === slaps.length - 1 ? 0.75 : 1.35;

          hp.type = 'highpass';
          hp.frequency.value = 680;

          g.gain.setValueAtTime(0.0001, st);
          g.gain.linearRampToValueAtTime(s.gain, st + 0.002);
          g.gain.exponentialRampToValueAtTime(0.0001, st + s.dur);

          src.connect(bp);
          bp.connect(hp);
          hp.connect(g);
          g.connect(bus);
          src.start(st);
          src.stop(st + s.dur + 0.02);
        });
        break;
      }

      case 'triangle': {
        cleanupDelayMs = 1900;
        const maxFreq = ctx.sampleRate * 0.44;
        const f0 = 1865;
        // Steel bar inharmonic partials with slight asymmetric beating pairs
        const partials = [
          { r: 1.0, g: 0.38, d: 1.45, beat: 7.2 },
          { r: 2.03, g: 0.28, d: 1.25, beat: 11.4 },
          { r: 3.01, g: 0.2, d: 0.95, beat: 0 },
          { r: 4.14, g: 0.14, d: 0.68, beat: 0 },
          { r: 5.42, g: 0.09, d: 0.45, beat: 0 },
        ];
        partials.forEach(({ r, g, d, beat }) => {
          const freq = f0 * r;
          if (freq < maxFreq) {
            this.playTone(ctx, bus, freq, t, d, 'sine', g, 0.002);
            if (beat > 0 && freq + beat < maxFreq) {
              this.playTone(ctx, bus, freq + beat, t, d * 0.92, 'sine', g * 0.55, 0.003);
            }
          }
        });

        // Sharp steel rod beater "tink" transient
        const tink = this.createBrightNoiseSource(ctx);
        const tinkBp = ctx.createBiquadFilter();
        const tinkGain = ctx.createGain();
        tinkBp.type = 'bandpass';
        tinkBp.frequency.value = 7400;
        tinkBp.Q.value = 2.1;
        tinkGain.gain.setValueAtTime(0.62, t);
        tinkGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.014);
        tink.connect(tinkBp);
        tinkBp.connect(tinkGain);
        tinkGain.connect(bus);
        tink.start(t);
        tink.stop(t + 0.025);
        break;
      }

      case 'gong': {
        cleanupDelayMs = 3900;
        // 1) Heavy soft-mallet low impact thud
        this.playTone(ctx, bus, 76, t, 0.52, 'sine', 0.72, 0.006, 48);
        const mallet = this.createNoiseSource(ctx);
        const malletLp = ctx.createBiquadFilter();
        const malletGain = ctx.createGain();
        malletLp.type = 'lowpass';
        malletLp.frequency.value = 310;
        malletGain.gain.setValueAtTime(0.0001, t);
        malletGain.gain.linearRampToValueAtTime(0.58, t + 0.012);
        malletGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
        mallet.connect(malletLp);
        malletLp.connect(malletGain);
        malletGain.connect(bus);
        mallet.start(t);
        mallet.stop(t + 0.22);

        // 2) Tam-tam bronze modal plate cluster with bloom swell
        const gongModes = [
          { f: 68, g: 0.34, d: 3.4, swell: 0.14 },
          { f: 97, g: 0.26, d: 3.2, swell: 0.16 },
          { f: 134, g: 0.24, d: 3.0, swell: 0.18 },
          { f: 179, g: 0.22, d: 2.7, swell: 0.15 },
          { f: 241, g: 0.18, d: 2.4, swell: 0.12 },
          { f: 328, g: 0.16, d: 2.1, swell: 0.14 },
          { f: 449, g: 0.13, d: 1.85, swell: 0.12 },
          { f: 598, g: 0.1, d: 1.55, swell: 0.1 },
          { f: 785, g: 0.08, d: 1.25, swell: 0.08 },
          { f: 1040, g: 0.06, d: 0.95, swell: 0.06 },
        ];
        gongModes.forEach(({ f, g, d, swell }, idx) => {
          const detune = idx % 2 === 0 ? 1.8 : -1.5;
          [f, f + detune].forEach((freq, pairIdx) => {
            const osc = ctx.createOscillator();
            const modeGain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(freq, t);
            const peak = pairIdx === 0 ? g : g * 0.6;
            modeGain.gain.setValueAtTime(0.0001, t);
            modeGain.gain.linearRampToValueAtTime(peak * 0.55, t + 0.02);
            modeGain.gain.linearRampToValueAtTime(peak, t + swell);
            modeGain.gain.exponentialRampToValueAtTime(0.0001, t + d);
            osc.connect(modeGain);
            modeGain.connect(bus);
            osc.start(t);
            osc.stop(t + d + 0.05);
          });
        });

        // 3) Warm shimmering bronze plate wash
        const wash = this.createBrightNoiseSource(ctx);
        const washBp = ctx.createBiquadFilter();
        const washGain = ctx.createGain();
        washBp.type = 'bandpass';
        washBp.frequency.setValueAtTime(1950, t);
        washBp.frequency.exponentialRampToValueAtTime(480, t + 2.8);
        washBp.Q.value = 0.9;
        washGain.gain.setValueAtTime(0.0001, t);
        washGain.gain.linearRampToValueAtTime(0.38, t + 0.14);
        washGain.gain.exponentialRampToValueAtTime(0.0001, t + 2.9);
        wash.connect(washBp);
        washBp.connect(washGain);
        washGain.connect(bus);
        wash.start(t);
        wash.stop(t + 3.0);
        break;
      }

      case 'fanfare_hit': {
        cleanupDelayMs = 1300;
        // 1) Rich orchestral brass section chord (C3, G3, C4, E4, G4, C5)
        const chord: Array<{ f: number; g: number }> = [
          { f: 130.81, g: 0.16 },
          { f: 196.0, g: 0.15 },
          { f: 261.63, g: 0.18 },
          { f: 329.63, g: 0.17 },
          { f: 392.0, g: 0.17 },
          { f: 523.25, g: 0.16 },
        ];
        chord.forEach(({ f, g }) => {
          this.playBrassNote(ctx, bus, f, t, 0.72, g);
        });

        // 2) Orchestral timpani punctuation underneath
        this.playTimpaniHit(ctx, bus, 130.81, t, 0.65, 0.56);

        // 3) Crisp crash cymbal splash on the downbeat
        const crash = this.createBrightNoiseSource(ctx);
        const crashHp = ctx.createBiquadFilter();
        const crashGain = ctx.createGain();
        crashHp.type = 'highpass';
        crashHp.frequency.value = 4200;
        crashGain.gain.setValueAtTime(0.0001, t);
        crashGain.gain.linearRampToValueAtTime(0.32, t + 0.006);
        crashGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.85);
        crash.connect(crashHp);
        crashHp.connect(crashGain);
        crashGain.connect(bus);
        crash.start(t);
        crash.stop(t + 0.9);
        break;
      }
    }

    window.setTimeout(() => {
      try {
        bus.disconnect();
        shaper.disconnect();
        outGain.disconnect();
        wet.disconnect();
      } catch {
        // ignore cleanup errors
      }
    }, cleanupDelayMs);
  }

  private createOrganicNoiseBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      let b3 = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.969 * b2 + white * 0.153852;
        b3 = 0.8665 * b3 + white * 0.3104856;
        data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + b3 + white * 0.12) * 0.22));
      }
    }
    return buffer;
  }

  private createWarmHallReverb(ctx: AudioContext, duration: number, decay: number): ConvolverNode {
    const length = Math.floor(ctx.sampleRate * duration);
    const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    const earlyTimes = [0.011, 0.019, 0.029, 0.043, 0.061];

    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < length; i++) {
        const env = Math.pow(1 - i / length, decay);
        const sample = (Math.random() * 2 - 1) * env;
        lp = lp * 0.65 + sample * 0.35;
        data[i] = lp * 0.78;
      }
      earlyTimes.forEach((sec, idx) => {
        const pos = Math.floor((sec + ch * 0.004) * ctx.sampleRate);
        if (pos < length) {
          data[pos] += (idx % 2 === 0 ? 1 : -1) * (0.25 / (idx + 1));
        }
      });
    }
    const convolver = ctx.createConvolver();
    convolver.buffer = impulse;
    return convolver;
  }

  public setMasterVolume(vol: number) {
    this.masterVolume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.02);
    }
  }

  public getAnalyser(): AnalyserNode | null {
    return this.analyser;
  }

  public stopAll(fadeSec = 0.25) {
    const entries = Array.from(this.activePlaybacks.values());
    entries.forEach((p) => p.stop(fadeSec));
    this.stopDeck('A');
    this.stopDeck('B');
    Array.from(this.activeLiveNotes.keys()).forEach((k) => this.stopLiveNote(k));
  }

  public play(
    sound: SoundEffect,
    options: { loop?: boolean; onEnded?: (instanceId: string) => void } = {}
  ): ActivePlayback {
    const ctx = this.ensureContext();
    const loop = Boolean(options.loop || sound.continuous);
    const instanceId = `${sound.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    const bus = ctx.createGain();
    bus.gain.setValueAtTime(0.001, ctx.currentTime);
    bus.gain.linearRampToValueAtTime(1, ctx.currentTime + 0.02);
    bus.connect(this.masterGain!);

    const wetBus = ctx.createGain();
    wetBus.gain.setValueAtTime(0.42, ctx.currentTime);
    bus.connect(wetBus);
    wetBus.connect(this.reverbSend!);

    let stopped = false;
    let loopTimer: number | null = null;
    let endTimer: number | null = null;
    const activeNodes: AudioNode[] = [bus, wetBus];
    const cleanups: CleanupFn[] = [];

    const isContinuousMusic = sound.synthId.startsWith('music_');
    let nextCycleAt = ctx.currentTime + 0.02;

    const scheduleCycle = (cycleStartTime: number) => {
      if (stopped) return;
      const cycleCleanup = this.synthesize(ctx, sound.synthId, bus, wetBus, cycleStartTime);
      cleanups.push(cycleCleanup);

      if (loop) {
        const cycleDuration = isContinuousMusic ? sound.durationSec : Math.max(0.6, sound.durationSec - 0.25);
        nextCycleAt = cycleStartTime + cycleDuration;
        const msUntilNext = Math.max(120, (nextCycleAt - ctx.currentTime - 0.18) * 1000);
        loopTimer = window.setTimeout(() => scheduleCycle(nextCycleAt), msUntilNext);
      } else {
        endTimer = window.setTimeout(() => {
          if (!stopped) {
            cleanupPlayback(0.06);
          }
        }, sound.durationSec * 1000 + 240);
      }
    };

    const cleanupPlayback = (fadeSec = 0.15) => {
      if (stopped) return;
      stopped = true;
      if (loopTimer !== null) window.clearTimeout(loopTimer);
      if (endTimer !== null) window.clearTimeout(endTimer);

      const now = ctx.currentTime;
      bus.gain.cancelScheduledValues(now);
      bus.gain.setValueAtTime(Math.max(0.001, bus.gain.value), now);
      bus.gain.linearRampToValueAtTime(0.0001, now + Math.max(0.03, fadeSec));

      window.setTimeout(() => {
        cleanups.forEach((fn) => {
          try {
            fn();
          } catch {
            // ignore
          }
        });
        activeNodes.forEach((node) => {
          try {
            node.disconnect();
          } catch {
            // ignore
          }
        });
      }, Math.max(40, fadeSec * 1000 + 50));

      this.activePlaybacks.delete(instanceId);
      options.onEnded?.(instanceId);
    };

    const handle: ActivePlayback = {
      instanceId,
      soundId: sound.id,
      title: sound.title,
      number: sound.number,
      startedAt: performance.now(),
      durationSec: sound.durationSec,
      loop,
      stop: cleanupPlayback,
    };

    this.activePlaybacks.set(instanceId, handle);
    scheduleCycle(nextCycleAt);
    return handle;
  }

  private createNoiseSource(ctx: AudioContext, loop = true): AudioBufferSourceNode {
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer!;
    src.loop = loop;
    return src;
  }

  private playTone(
    ctx: AudioContext,
    dest: AudioNode,
    freq: number,
    startTime: number,
    duration: number,
    type: OscillatorType = 'sine',
    peakGain = 0.25,
    attack = 0.015,
    endFreq?: number
  ): OscillatorNode {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, startTime);
    if (endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), startTime + duration);
    }

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + Math.min(attack, duration * 0.4));
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(dest);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.05);
    return osc;
  }

  private playPluckedString(
    ctx: AudioContext,
    dest: AudioNode,
    freq: number,
    startTime: number,
    duration: number,
    peakGain = 0.2,
    register?: <T extends { stop: () => void }>(n: T) => T
  ) {
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const lp = ctx.createBiquadFilter();
    const g = ctx.createGain();

    osc1.type = 'triangle';
    osc2.type = 'sawtooth';
    osc1.frequency.setValueAtTime(freq, startTime);
    osc2.frequency.setValueAtTime(freq * 2, startTime);

    const g2 = ctx.createGain();
    g2.gain.value = 0.22;

    lp.type = 'lowpass';
    lp.Q.value = 1.0;
    lp.frequency.setValueAtTime(Math.min(8500, freq * 7.0), startTime);
    lp.frequency.exponentialRampToValueAtTime(Math.max(240, freq * 1.35), startTime + Math.min(0.6, duration * 0.55));

    g.gain.setValueAtTime(0.0001, startTime);
    g.gain.linearRampToValueAtTime(peakGain, startTime + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc1.connect(lp);
    osc2.connect(g2);
    g2.connect(lp);
    lp.connect(g);
    g.connect(dest);

    osc1.start(startTime);
    osc2.start(startTime);
    osc1.stop(startTime + duration + 0.04);
    osc2.stop(startTime + duration + 0.04);
    register?.(osc1);
    register?.(osc2);
  }

  private playStringVoice(
    ctx: AudioContext,
    dest: AudioNode,
    freq: number,
    startTime: number,
    duration: number,
    peakGain = 0.09,
    attack = 0.35,
    cutoffMult = 3.0,
    register?: <T extends { stop: () => void }>(n: T) => T
  ) {
    const lp = ctx.createBiquadFilter();
    const g = ctx.createGain();
    lp.type = 'lowpass';
    lp.Q.value = 0.85;
    lp.frequency.setValueAtTime(Math.max(160, freq * 1.2), startTime);
    lp.frequency.linearRampToValueAtTime(Math.min(5000, freq * cutoffMult), startTime + Math.min(attack * 1.3, duration * 0.5));
    lp.frequency.linearRampToValueAtTime(Math.max(180, freq * 1.7), startTime + duration);

    g.gain.setValueAtTime(0.0001, startTime);
    g.gain.linearRampToValueAtTime(peakGain, startTime + Math.min(attack, duration * 0.45));
    g.gain.setValueAtTime(peakGain * 0.9, startTime + Math.max(attack, duration - 0.35));
    g.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    [-6, 0, 6].forEach((detune) => {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, startTime);
      osc.detune.setValueAtTime(detune, startTime);
      osc.connect(lp);
      osc.start(startTime);
      osc.stop(startTime + duration + 0.04);
      register?.(osc);
    });

    lp.connect(g);
    g.connect(dest);
  }

  private playBrassNote(
    ctx: AudioContext,
    dest: AudioNode,
    freq: number,
    startTime: number,
    duration: number,
    peakGain = 0.16,
    register?: <T extends { stop: () => void }>(n: T) => T
  ) {
    const lp = ctx.createBiquadFilter();
    const g = ctx.createGain();

    lp.type = 'lowpass';
    lp.Q.value = 1.5;
    lp.frequency.setValueAtTime(Math.max(300, freq * 1.1), startTime);
    lp.frequency.exponentialRampToValueAtTime(Math.min(5500, freq * 5.6), startTime + 0.08);
    lp.frequency.exponentialRampToValueAtTime(Math.max(350, freq * 2.2), startTime + duration);

    g.gain.setValueAtTime(0.0001, startTime);
    g.gain.linearRampToValueAtTime(peakGain, startTime + 0.045);
    g.gain.setValueAtTime(peakGain * 0.85, startTime + Math.max(0.05, duration - 0.14));
    g.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    [-5, 5].forEach((detune) => {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq * 0.985, startTime);
      osc.frequency.exponentialRampToValueAtTime(freq, startTime + 0.05);
      osc.detune.setValueAtTime(detune, startTime);
      osc.connect(lp);
      osc.start(startTime);
      osc.stop(startTime + duration + 0.04);
      register?.(osc);
    });

    lp.connect(g);
    g.connect(dest);
  }

  /**
   * Warm organic vocal-tract synthesizer with soft-filtered glottal source,
   * breath aspiration, amplitude tremolo, and moving F1/F2/F3 formants.
   */
  private playOrganicVocal(
    ctx: AudioContext,
    dest: AudioNode,
    opts: {
      startTime: number;
      duration: number;
      f0Start: number;
      f0Peak?: number;
      f0End: number;
      f1: [number, number];
      f2: [number, number];
      f3?: number;
      tremoloHz?: number;
      tremoloDepth?: number;
      vibratoHz?: number;
      vibratoDepth?: number;
      breathAmount?: number;
      warmCutoff?: number;
      attack?: number;
      gain?: number;
    },
    register?: <T extends { stop: () => void }>(n: T) => T
  ) {
    const {
      startTime,
      duration,
      f0Start,
      f0Peak,
      f0End,
      f1,
      f2,
      f3 = 2600,
      tremoloHz = 0,
      tremoloDepth = 0,
      vibratoHz = 0,
      vibratoDepth = 0,
      breathAmount = 0.05,
      warmCutoff = 2600,
      attack = 0.06,
      gain = 0.34,
    } = opts;

    // Glottal source: blend triangle + soft-filtered sawtooth so there is zero harsh buzz
    const saw = ctx.createOscillator();
    const tri = ctx.createOscillator();
    saw.type = 'sawtooth';
    tri.type = 'triangle';

    const setPitch = (osc: OscillatorNode) => {
      osc.frequency.setValueAtTime(f0Start, startTime);
      if (f0Peak !== undefined) {
        osc.frequency.linearRampToValueAtTime(f0Peak, startTime + duration * 0.28);
      }
      osc.frequency.exponentialRampToValueAtTime(Math.max(30, f0End), startTime + duration);
    };
    setPitch(saw);
    setPitch(tri);

    if (vibratoHz > 0 && vibratoDepth > 0) {
      const vib = ctx.createOscillator();
      const vg = ctx.createGain();
      vib.frequency.setValueAtTime(vibratoHz, startTime);
      vg.gain.setValueAtTime(vibratoDepth, startTime);
      vib.connect(vg);
      vg.connect(saw.frequency);
      vg.connect(tri.frequency);
      vib.start(startTime);
      vib.stop(startTime + duration + 0.05);
      register?.(vib);
    }

    const glottalMix = ctx.createGain();
    const sawGain = ctx.createGain();
    const triGain = ctx.createGain();
    sawGain.gain.value = 0.55;
    triGain.gain.value = 0.45;
    saw.connect(sawGain);
    tri.connect(triGain);
    sawGain.connect(glottalMix);
    triGain.connect(glottalMix);

    // Subtle organic air breath
    if (breathAmount > 0) {
      const breath = this.createNoiseSource(ctx);
      const bBp = ctx.createBiquadFilter();
      const bGain = ctx.createGain();
      bBp.type = 'bandpass';
      bBp.frequency.value = (f2[0] + f2[1]) * 0.5;
      bBp.Q.value = 1.4;
      bGain.gain.value = breathAmount;
      breath.connect(bBp);
      bBp.connect(bGain);
      bGain.connect(glottalMix);
      breath.start(startTime);
      breath.stop(startTime + duration + 0.05);
      register?.(breath);
    }

    // Warm anti-buzz ceiling
    const ceiling = ctx.createBiquadFilter();
    ceiling.type = 'lowpass';
    ceiling.frequency.value = warmCutoff;
    ceiling.Q.value = 0.7;
    glottalMix.connect(ceiling);

    // Master output envelope + optional throat tremolo (e.g. sheep bleat)
    const outEnv = ctx.createGain();
    outEnv.gain.setValueAtTime(0.0001, startTime);
    outEnv.gain.linearRampToValueAtTime(gain, startTime + Math.min(attack, duration * 0.35));
    outEnv.gain.setValueAtTime(gain * 0.88, startTime + Math.max(attack, duration * 0.65));
    outEnv.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    let finalDest: AudioNode = outEnv;
    if (tremoloHz > 0 && tremoloDepth > 0) {
      const tremNode = ctx.createGain();
      tremNode.gain.value = 1 - tremoloDepth * 0.5;
      const tremLfo = ctx.createOscillator();
      const tremAmt = ctx.createGain();
      tremLfo.frequency.value = tremoloHz;
      tremAmt.gain.value = tremoloDepth * 0.5;
      tremLfo.connect(tremAmt);
      tremAmt.connect(tremNode.gain);
      tremNode.connect(outEnv);
      tremLfo.start(startTime);
      tremLfo.stop(startTime + duration + 0.05);
      register?.(tremLfo);
      finalDest = tremNode;
    }

    // Parallel natural vowel formants with moderate Q (no whistling!)
    const formants: Array<{ start: number; end: number; q: number; w: number }> = [
      { start: f1[0], end: f1[1], q: 2.3, w: 0.65 },
      { start: f2[0], end: f2[1], q: 2.8, w: 0.32 },
      { start: f3, end: f3 * 0.92, q: 3.2, w: 0.1 },
    ];

    formants.forEach(({ start, end, q, w }) => {
      const bp = ctx.createBiquadFilter();
      const fg = ctx.createGain();
      bp.type = 'bandpass';
      bp.Q.value = q;
      bp.frequency.setValueAtTime(start, startTime);
      bp.frequency.linearRampToValueAtTime(end, startTime + duration);
      fg.gain.value = w;
      ceiling.connect(bp);
      bp.connect(fg);
      fg.connect(finalDest);
    });

    outEnv.connect(dest);
    saw.start(startTime);
    tri.start(startTime);
    saw.stop(startTime + duration + 0.05);
    tri.stop(startTime + duration + 0.05);
    register?.(saw);
    register?.(tri);
  }

  private playBellModal(
    ctx: AudioContext,
    dest: AudioNode,
    fundamental: number,
    startTime: number,
    duration: number,
    peakGain = 0.26,
    register?: <T extends { stop: () => void }>(n: T) => T
  ) {
    const partials = [
      { r: 0.5, g: 0.55, d: duration },
      { r: 1.0, g: 1.0, d: duration * 0.92 },
      { r: 1.185, g: 0.5, d: duration * 0.72 },
      { r: 1.506, g: 0.36, d: duration * 0.6 },
      { r: 2.0, g: 0.32, d: duration * 0.5 },
      { r: 2.514, g: 0.18, d: duration * 0.35 },
      { r: 3.01, g: 0.12, d: duration * 0.25 },
    ];
    partials.forEach(({ r, g, d }) => {
      const osc = this.playTone(ctx, dest, fundamental * r, startTime, d, 'sine', peakGain * g, 0.004);
      register?.(osc);
    });
    const click = this.createNoiseSource(ctx);
    const bp = ctx.createBiquadFilter();
    const cg = ctx.createGain();
    bp.type = 'bandpass';
    bp.frequency.value = Math.min(7000, fundamental * 4.5);
    bp.Q.value = 2.4;
    cg.gain.setValueAtTime(peakGain * 0.45, startTime);
    cg.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.035);
    click.connect(bp);
    bp.connect(cg);
    cg.connect(dest);
    click.start(startTime);
    click.stop(startTime + 0.05);
    register?.(click);
  }

  private playWoodImpact(
    ctx: AudioContext,
    dest: AudioNode,
    startTime: number,
    bodyFreq: number,
    gain = 0.45,
    register?: <T extends { stop: () => void }>(n: T) => T
  ) {
    const thump = this.playTone(ctx, dest, bodyFreq, startTime, 0.14, 'sine', gain, 0.003, bodyFreq * 0.52);
    const knock = this.playTone(ctx, dest, bodyFreq * 2.35, startTime, 0.06, 'triangle', gain * 0.45, 0.002, bodyFreq * 1.1);
    register?.(thump);
    register?.(knock);

    const crack = this.createNoiseSource(ctx);
    const bp = ctx.createBiquadFilter();
    const cg = ctx.createGain();
    bp.type = 'bandpass';
    bp.frequency.value = bodyFreq * 6.5;
    bp.Q.value = 1.8;
    cg.gain.setValueAtTime(gain * 0.55, startTime);
    cg.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.028);
    crack.connect(bp);
    bp.connect(cg);
    cg.connect(dest);
    crack.start(startTime);
    crack.stop(startTime + 0.04);
    register?.(crack);
  }

  private playTimpaniHit(
    ctx: AudioContext,
    dest: AudioNode,
    freq: number,
    startTime: number,
    duration = 1.1,
    gain = 0.42,
    register?: <T extends { stop: () => void }>(n: T) => T
  ) {
    register?.(this.playTone(ctx, dest, freq * 1.35, startTime, duration, 'sine', gain, 0.006, freq));
    register?.(this.playTone(ctx, dest, freq * 2.02, startTime, duration * 0.6, 'triangle', gain * 0.35, 0.006, freq * 1.5));
    const mallet = this.createNoiseSource(ctx);
    const lp = ctx.createBiquadFilter();
    const mg = ctx.createGain();
    lp.type = 'lowpass';
    lp.frequency.value = 600;
    mg.gain.setValueAtTime(gain * 0.55, startTime);
    mg.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.06);
    mallet.connect(lp);
    lp.connect(mg);
    mg.connect(dest);
    mallet.start(startTime);
    mallet.stop(startTime + 0.08);
    register?.(mallet);
  }

  private playBreathFluteNote(
    ctx: AudioContext,
    dest: AudioNode,
    freq: number,
    startTime: number,
    duration: number,
    gain = 0.22,
    register?: <T extends { stop: () => void }>(n: T) => T
  ) {
    const osc = ctx.createOscillator();
    const tri = ctx.createOscillator();
    const g = ctx.createGain();
    const gTri = ctx.createGain();
    osc.type = 'sine';
    tri.type = 'triangle';
    osc.frequency.setValueAtTime(freq * 0.97, startTime);
    osc.frequency.exponentialRampToValueAtTime(freq, startTime + 0.04);
    tri.frequency.setValueAtTime(freq, startTime);
    gTri.gain.value = 0.18;

    const lfo = ctx.createOscillator();
    const lg = ctx.createGain();
    lfo.frequency.value = 5.2;
    lg.gain.setValueAtTime(0, startTime);
    lg.gain.linearRampToValueAtTime(freq * 0.012, startTime + Math.min(0.22, duration * 0.4));
    lfo.connect(lg);
    lg.connect(osc.frequency);
    lfo.connect(tri.frequency);

    g.gain.setValueAtTime(0.0001, startTime);
    g.gain.linearRampToValueAtTime(gain, startTime + 0.06);
    g.gain.setValueAtTime(gain * 0.88, startTime + Math.max(0.07, duration - 0.08));
    g.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(g);
    tri.connect(gTri);
    gTri.connect(g);
    g.connect(dest);

    const breath = this.createNoiseSource(ctx);
    const bp = ctx.createBiquadFilter();
    const bg = ctx.createGain();
    bp.type = 'bandpass';
    bp.frequency.value = freq * 2.2;
    bp.Q.value = 4.5;
    bg.gain.setValueAtTime(0.0001, startTime);
    bg.gain.linearRampToValueAtTime(gain * 0.22, startTime + 0.035);
    bg.gain.exponentialRampToValueAtTime(gain * 0.06, startTime + 0.12);
    bg.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
    breath.connect(bp);
    bp.connect(bg);
    bg.connect(dest);

    osc.start(startTime);
    tri.start(startTime);
    lfo.start(startTime);
    breath.start(startTime);
    osc.stop(startTime + duration + 0.04);
    tri.stop(startTime + duration + 0.04);
    lfo.stop(startTime + duration + 0.04);
    breath.stop(startTime + duration + 0.04);
    register?.(osc);
    register?.(tri);
    register?.(lfo);
    register?.(breath);
  }

  /**
   * Realistic breathy theatrical villain laugh ("Hua-ha-ha-ha").
   */
  private playEvilLaughPhrase(
    ctx: AudioContext,
    dry: AudioNode,
    t: number,
    register: <T extends { stop: () => void }>(n: T) => T
  ) {
    [138, 128, 118, 108, 96].forEach((f, idx) => {
      const st = t + idx * 0.34;
      // Breathy "H" onset before each chuckle syllable
      const breath = register(this.createNoiseSource(ctx));
      const bBp = ctx.createBiquadFilter();
      const bG = ctx.createGain();
      bBp.type = 'bandpass';
      bBp.frequency.value = 950;
      bBp.Q.value = 1.2;
      bG.gain.setValueAtTime(0.0001, st);
      bG.gain.linearRampToValueAtTime(0.24, st + 0.03);
      bG.gain.exponentialRampToValueAtTime(0.0001, st + 0.11);
      breath.connect(bBp);
      bBp.connect(bG);
      bG.connect(dry);
      breath.start(st);
      breath.stop(st + 0.13);

      this.playOrganicVocal(
        ctx,
        dry,
        {
          startTime: st + 0.025,
          duration: 0.25,
          f0Start: f,
          f0Peak: f * 1.06,
          f0End: f * 0.82,
          f1: [620, 540],
          f2: [1080, 920],
          f3: 2250,
          warmCutoff: 2100,
          breathAmount: 0.08,
          attack: 0.03,
          gain: 0.34,
        },
        register
      );
    });
  }

  private synthesize(
    ctx: AudioContext,
    synthId: string,
    dry: AudioNode,
    wet: GainNode,
    t: number
  ): CleanupFn {
    const stoppables: Array<{ stop: () => void }> = [];
    const register = <T extends { stop: () => void }>(node: T): T => {
      stoppables.push(node);
      return node;
    };

    const setWet = (amt: number) => {
      wet.gain.setValueAtTime(amt, t);
    };

    switch (synthId) {
      // ==================== I. WEJŚCIA POSTACI ====================

      case 'entrance_angel': {
        setWet(0.78);
        for (let i = 0; i < 2; i++) {
          const st = t + i * 0.38;
          const src = register(this.createNoiseSource(ctx));
          const bp = ctx.createBiquadFilter();
          const g = ctx.createGain();
          bp.type = 'bandpass';
          bp.frequency.setValueAtTime(480, st);
          bp.frequency.exponentialRampToValueAtTime(1150, st + 0.18);
          bp.frequency.exponentialRampToValueAtTime(420, st + 0.36);
          bp.Q.value = 1.6;
          g.gain.setValueAtTime(0.0001, st);
          g.gain.linearRampToValueAtTime(0.22, st + 0.12);
          g.gain.exponentialRampToValueAtTime(0.0001, st + 0.42);
          src.connect(bp);
          bp.connect(g);
          g.connect(dry);
          src.start(st);
          src.stop(st + 0.45);
        }
        [523.25, 659.25, 783.99, 987.77, 1318.5, 1567.98].forEach((f, idx) => {
          this.playPluckedString(ctx, dry, f, t + 0.15 + idx * 0.12, 2.2, 0.17, register);
        });
        [261.63, 392.0, 493.88, 659.25].forEach((f) => {
          this.playStringVoice(ctx, dry, f, t + 0.35, 3.1, 0.065, 0.5, 2.6, register);
        });
        break;
      }

      case 'entrance_devil': {
        setWet(0.62);
        const fire = register(this.createNoiseSource(ctx));
        const bp = ctx.createBiquadFilter();
        const fg = ctx.createGain();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(140, t);
        bp.frequency.exponentialRampToValueAtTime(1400, t + 0.25);
        bp.frequency.exponentialRampToValueAtTime(220, t + 1.8);
        bp.Q.value = 1.3;
        fg.gain.setValueAtTime(0.0001, t);
        fg.gain.linearRampToValueAtTime(0.42, t + 0.14);
        fg.gain.exponentialRampToValueAtTime(0.0001, t + 2.0);
        fire.connect(bp);
        bp.connect(fg);
        fg.connect(dry);
        fire.start(t);
        fire.stop(t + 2.05);

        this.playTimpaniHit(ctx, dry, 73.42, t, 1.4, 0.45, register);
        [110.0, 155.56, 220.0].forEach((f) => {
          this.playBrassNote(ctx, dry, f, t + 0.08, 1.8, 0.13, register);
        });
        for (let i = 0; i < 6; i++) {
          const cf = 1500 + (i % 3) * 480;
          register(this.playTone(ctx, dry, cf, t + 0.25 + i * 0.11, 0.18, 'triangle', 0.09, 0.002));
          register(this.playTone(ctx, dry, cf * 1.53, t + 0.25 + i * 0.11, 0.15, 'sine', 0.09, 0.002));
        }
        this.playEvilLaughPhrase(ctx, dry, t + 1.15, register);
        break;
      }

      case 'entrance_evil': {
        setWet(0.65);
        this.playTimpaniHit(ctx, dry, 82.41, t, 1.3, 0.34, register);
        [110.0, 164.81, 233.08, 261.63].forEach((f) => {
          this.playStringVoice(ctx, dry, f, t + 0.05, 2.8, 0.085, 0.45, 2.2, register);
        });
        [220.0, 207.65, 196.0, 155.56].forEach((f, idx) => {
          this.playStringVoice(ctx, dry, f, t + 0.4 + idx * 0.55, 0.65, 0.11, 0.08, 2.4, register);
        });
        break;
      }

      case 'herod_entrance': {
        setWet(0.58);
        for (let i = 0; i < 22; i++) {
          const st = t + i * 0.095;
          const src = register(this.createNoiseSource(ctx));
          const bp = ctx.createBiquadFilter();
          const g = ctx.createGain();
          bp.type = 'bandpass';
          bp.frequency.value = 1850;
          bp.Q.value = 1.4;
          const amp = 0.05 + (i / 22) * 0.24;
          g.gain.setValueAtTime(amp, st);
          g.gain.exponentialRampToValueAtTime(0.0001, st + 0.08);
          src.connect(bp);
          bp.connect(g);
          g.connect(dry);
          src.start(st);
          src.stop(st + 0.09);
        }
        this.playTimpaniHit(ctx, dry, 98.0, t + 2.08, 1.3, 0.48, register);
        [146.83, 220.0, 293.66, 349.23].forEach((f) => {
          this.playBrassNote(ctx, dry, f, t + 2.1, 1.25, 0.15, register);
        });
        break;
      }

      case 'entrance_death': {
        setWet(0.82);
        const wind = register(this.createNoiseSource(ctx));
        const bp = ctx.createBiquadFilter();
        const wg = ctx.createGain();
        bp.type = 'bandpass';
        bp.Q.value = 4.2;
        bp.frequency.setValueAtTime(320, t);
        bp.frequency.exponentialRampToValueAtTime(1050, t + 1.1);
        bp.frequency.exponentialRampToValueAtTime(210, t + 3.2);
        wg.gain.setValueAtTime(0.0001, t);
        wg.gain.linearRampToValueAtTime(0.28, t + 0.7);
        wg.gain.exponentialRampToValueAtTime(0.0001, t + 3.3);
        wind.connect(bp);
        bp.connect(wg);
        wg.connect(dry);
        wind.start(t);
        wind.stop(t + 3.35);

        const slice = register(this.createNoiseSource(ctx));
        const sbp = ctx.createBiquadFilter();
        const sg = ctx.createGain();
        sbp.type = 'bandpass';
        sbp.Q.value = 7;
        sbp.frequency.setValueAtTime(900, t + 0.6);
        sbp.frequency.exponentialRampToValueAtTime(4800, t + 0.95);
        sbp.frequency.exponentialRampToValueAtTime(400, t + 1.5);
        sg.gain.setValueAtTime(0.0001, t + 0.6);
        sg.gain.linearRampToValueAtTime(0.32, t + 0.92);
        sg.gain.exponentialRampToValueAtTime(0.0001, t + 1.55);
        slice.connect(sbp);
        sbp.connect(sg);
        sg.connect(dry);
        slice.start(t + 0.6);
        slice.stop(t + 1.6);

        this.playBellModal(ctx, dry, 146.83, t + 0.95, 2.5, 0.28, register);
        break;
      }

      case 'entrance_shepherds': {
        setWet(0.45);
        for (let i = 0; i < 4; i++) {
          const st = t + i * 0.46;
          const src = register(this.createNoiseSource(ctx));
          const hp = ctx.createBiquadFilter();
          const g = ctx.createGain();
          hp.type = 'bandpass';
          hp.frequency.value = 2500 + (i % 2) * 350;
          hp.Q.value = 1.8;
          g.gain.setValueAtTime(0.0001, st);
          g.gain.linearRampToValueAtTime(0.2, st + 0.03);
          g.gain.exponentialRampToValueAtTime(0.0001, st + 0.18);
          src.connect(hp);
          hp.connect(g);
          g.connect(dry);
          src.start(st);
          src.stop(st + 0.2);

          this.playBellModal(ctx, dry, 587.33 + (i % 2) * 140, st + 0.02, 0.45, 0.09, register);
        }
        [
          { f: 587.33, at: 0.4, d: 0.32 },
          { f: 739.99, at: 0.74, d: 0.32 },
          { f: 880.0, at: 1.08, d: 0.5 },
          { f: 783.99, at: 1.62, d: 0.35 },
          { f: 880.0, at: 2.0, d: 1.2 },
        ].forEach(({ f, at, d }) => {
          this.playBreathFluteNote(ctx, dry, f, t + at, d, 0.24, register);
        });
        break;
      }

      case 'entrance_kings': {
        setWet(0.65);
        this.playTimpaniHit(ctx, dry, 130.81, t, 1.2, 0.38, register);
        this.playTimpaniHit(ctx, dry, 196.0, t + 1.5, 1.4, 0.4, register);
        [
          { f: 392.0, at: 0.0, d: 0.34 },
          { f: 523.25, at: 0.36, d: 0.34 },
          { f: 659.25, at: 0.72, d: 0.65 },
          { f: 587.33, at: 1.45, d: 0.32 },
          { f: 783.99, at: 1.8, d: 1.6 },
        ].forEach(({ f, at, d }) => {
          this.playBrassNote(ctx, dry, f, t + at, d, 0.16, register);
          this.playBrassNote(ctx, dry, f * 0.5, t + at, d, 0.11, register);
        });
        break;
      }

      case 'entrance_mary_joseph': {
        setWet(0.7);
        [261.63, 329.63, 392.0, 523.25].forEach((f) => {
          this.playStringVoice(ctx, dry, f, t, 3.3, 0.075, 0.55, 2.5, register);
        });
        [392.0, 523.25, 659.25, 783.99, 659.25, 1046.5].forEach((f, idx) => {
          this.playPluckedString(ctx, dry, f, t + 0.15 + idx * 0.42, 1.8, 0.15, register);
        });
        break;
      }

      // ==================== II. MUZYKA CIĄGŁA ====================

      case 'music_heaven': {
        setWet(0.75);
        [
          { at: 0.0, d: 2.1, notes: [261.63, 392.0, 493.88, 587.33] },
          { at: 2.0, d: 2.1, notes: [349.23, 440.0, 523.25, 659.25] },
          { at: 4.0, d: 2.1, notes: [293.66, 392.0, 493.88, 659.25] },
          { at: 6.0, d: 2.15, notes: [261.63, 329.63, 392.0, 523.25] },
        ].forEach(({ at, d, notes }) => {
          notes.forEach((f) => {
            this.playStringVoice(ctx, dry, f, t + at, d, 0.052, 0.45, 2.4, register);
          });
        });
        [
          523.25, 659.25, 783.99, 987.77, 698.46, 880.0, 1046.5, 1318.5, 587.33, 783.99, 987.77,
          1318.5, 523.25, 783.99, 1046.5, 1567.98,
        ].forEach((f, idx) => {
          this.playPluckedString(ctx, dry, f, t + idx * 0.5, 1.5, 0.13, register);
        });
        break;
      }

      case 'music_pastoral': {
        setWet(0.55);
        this.playStringVoice(ctx, dry, 196.0, t, 8.15, 0.06, 0.6, 1.8, register);
        this.playStringVoice(ctx, dry, 293.66, t, 8.15, 0.045, 0.6, 1.9, register);
        [
          { f: 587.33, at: 0.2, d: 0.85 },
          { f: 659.25, at: 1.1, d: 0.6 },
          { f: 783.99, at: 1.8, d: 1.2 },
          { f: 659.25, at: 3.2, d: 0.75 },
          { f: 587.33, at: 4.1, d: 1.1 },
          { f: 493.88, at: 5.4, d: 0.8 },
          { f: 440.0, at: 6.3, d: 0.6 },
          { f: 392.0, at: 7.0, d: 0.9 },
        ].forEach(({ f, at, d }) => {
          this.playBreathFluteNote(ctx, dry, f, t + at, d, 0.16, register);
        });
        break;
      }

      case 'music_dark_herod': {
        setWet(0.6);
        for (let i = 0; i < 8; i++) {
          const at = t + i * 1.0;
          this.playTimpaniHit(ctx, dry, i % 2 === 0 ? 73.42 : 82.41, at, 0.9, i % 2 === 0 ? 0.3 : 0.2, register);
        }
        [146.83, 220.0, 261.63, 277.18].forEach((f, idx) => {
          this.playStringVoice(ctx, dry, f, t + idx * 0.05, 8.15, 0.06, 0.4, 2.0, register);
        });
        [146.83, 174.61, 164.81, 155.56, 146.83, 174.61, 207.65, 196.0].forEach((f, idx) => {
          this.playBrassNote(ctx, dry, f, t + idx * 1.0, 0.75, 0.1, register);
        });
        break;
      }

      case 'music_caravan': {
        setWet(0.5);
        for (let i = 0; i < 16; i++) {
          const st = t + i * 0.5;
          this.playWoodImpact(ctx, dry, st, i % 4 === 0 ? 95 : 145, i % 4 === 0 ? 0.28 : 0.15, register);
          if (i % 2 === 0) {
            register(this.playTone(ctx, dry, 1950, st + 0.05, 0.22, 'sine', 0.035, 0.004));
          }
        }
        this.playStringVoice(ctx, dry, 146.83, t, 8.15, 0.07, 0.4, 1.8, register);
        this.playStringVoice(ctx, dry, 220.0, t, 8.15, 0.05, 0.4, 1.8, register);
        [
          293.66, 311.13, 369.99, 392.0, 440.0, 392.0, 369.99, 311.13, 293.66, 369.99, 440.0,
          466.16, 440.0, 392.0, 369.99, 293.66,
        ].forEach((f, idx) => {
          this.playPluckedString(ctx, dry, f, t + idx * 0.5, 0.9, 0.17, register);
        });
        break;
      }

      case 'music_lullaby': {
        setWet(0.65);
        [261.63, 329.63, 392.0].forEach((f) => {
          this.playStringVoice(ctx, dry, f, t, 4.1, 0.045, 0.5, 2.0, register);
        });
        [196.0, 293.66, 392.0].forEach((f) => {
          this.playStringVoice(ctx, dry, f, t + 4.0, 4.15, 0.045, 0.5, 2.0, register);
        });
        [
          { f: 659.25, at: 0.0 },
          { f: 659.25, at: 0.5 },
          { f: 659.25, at: 1.0 },
          { f: 783.99, at: 1.5 },
          { f: 739.99, at: 2.0 },
          { f: 659.25, at: 2.5 },
          { f: 587.33, at: 3.0 },
          { f: 587.33, at: 4.0 },
          { f: 739.99, at: 4.5 },
          { f: 880.0, at: 5.0 },
          { f: 783.99, at: 5.5 },
          { f: 739.99, at: 6.0 },
          { f: 659.25, at: 6.5 },
          { f: 523.25, at: 7.0 },
        ].forEach(({ f, at }) => {
          register(this.playTone(ctx, dry, f * 2, t + at, 1.0, 'sine', 0.11, 0.004));
          register(this.playTone(ctx, dry, f * 4, t + at, 0.35, 'sine', 0.03, 0.004));
        });
        break;
      }

      case 'music_finale_carol': {
        setWet(0.75);
        [
          { at: 0.0, notes: [130.81, 261.63, 329.63, 392.0] },
          { at: 2.0, notes: [174.61, 261.63, 349.23, 440.0] },
          { at: 4.0, notes: [196.0, 293.66, 392.0, 493.88] },
          { at: 6.0, notes: [130.81, 261.63, 329.63, 523.25] },
        ].forEach(({ at, notes }) => {
          notes.forEach((f) => {
            this.playStringVoice(ctx, dry, f, t + at, 2.15, 0.055, 0.35, 3.0, register);
          });
          this.playBellModal(ctx, dry, notes[3] * 2, t + at, 2.0, 0.09, register);
        });
        break;
      }

      case 'music_night_campfire': {
        setWet(0.42);
        const wind = register(this.createNoiseSource(ctx));
        const bp = ctx.createBiquadFilter();
        const wg = ctx.createGain();
        bp.type = 'bandpass';
        bp.Q.value = 3.6;
        bp.frequency.setValueAtTime(260, t);
        bp.frequency.linearRampToValueAtTime(520, t + 2.8);
        bp.frequency.linearRampToValueAtTime(240, t + 6.0);
        wg.gain.setValueAtTime(0.18, t);
        wg.gain.setValueAtTime(0.18, t + 5.8);
        wind.connect(bp);
        bp.connect(wg);
        wg.connect(dry);
        wind.start(t);
        wind.stop(t + 6.1);

        const fire = register(this.createNoiseSource(ctx));
        const lp = ctx.createBiquadFilter();
        const fg = ctx.createGain();
        lp.type = 'lowpass';
        lp.frequency.value = 240;
        fg.gain.setValueAtTime(0.22, t);
        fire.connect(lp);
        lp.connect(fg);
        fg.connect(dry);
        fire.start(t);
        fire.stop(t + 6.1);

        for (let i = 0; i < 28; i++) {
          const st = t + Math.random() * 5.8;
          const pop = register(this.createNoiseSource(ctx));
          const pbp = ctx.createBiquadFilter();
          const pg = ctx.createGain();
          pbp.type = 'bandpass';
          pbp.frequency.value = 1600 + Math.random() * 3200;
          pbp.Q.value = 3.2;
          pg.gain.setValueAtTime(0.18 + Math.random() * 0.22, st);
          pg.gain.exponentialRampToValueAtTime(0.0001, st + 0.025 + Math.random() * 0.025);
          pop.connect(pbp);
          pbp.connect(pg);
          pg.connect(dry);
          pop.start(st);
          pop.stop(st + 0.06);
        }
        break;
      }

      case 'music_interlude': {
        setWet(0.45);
        [196.0, 293.66, 261.63, 293.66, 196.0, 293.66, 246.94, 293.66].forEach((f, idx) => {
          this.playPluckedString(ctx, dry, f * 0.5, t + idx * 1.0, 0.85, 0.16, register);
        });
        [
          { f: 587.33, at: 0.0 },
          { f: 659.25, at: 0.5 },
          { f: 783.99, at: 1.0 },
          { f: 659.25, at: 1.5 },
          { f: 587.33, at: 2.0 },
          { f: 493.88, at: 2.5 },
          { f: 587.33, at: 3.0 },
          { f: 783.99, at: 4.0 },
          { f: 880.0, at: 4.5 },
          { f: 783.99, at: 5.0 },
          { f: 659.25, at: 5.5 },
          { f: 587.33, at: 6.0 },
          { f: 493.88, at: 6.5 },
          { f: 392.0, at: 7.0 },
        ].forEach(({ f, at }) => {
          this.playPluckedString(ctx, dry, f, t + at, 0.75, 0.17, register);
        });
        break;
      }

      // ==================== III. NIEBO, GWIAZDA I CUDA ====================

      case 'star_appear': {
        setWet(0.82);
        this.playStringVoice(ctx, dry, 261.63, t, 3.4, 0.08, 0.4, 3.0, register);
        this.playStringVoice(ctx, dry, 392.0, t, 3.4, 0.07, 0.4, 3.0, register);
        [1046.5, 1318.5, 1567.98, 2093.0, 2637.02].forEach((f, idx) => {
          this.playBellModal(ctx, dry, f, t + idx * 0.18, 2.4 - idx * 0.2, 0.11, register);
        });
        break;
      }

      case 'angel_choir': {
        setWet(0.85);
        [261.63, 329.63, 392.0, 493.88, 587.33].forEach((f) => {
          this.playStringVoice(ctx, dry, f, t, 4.5, 0.065, 0.9, 2.5, register);
        });
        break;
      }

      case 'angel_wings': {
        setWet(0.45);
        for (let i = 0; i < 4; i++) {
          const st = t + i * 0.44;
          const src = register(this.createNoiseSource(ctx));
          const bp = ctx.createBiquadFilter();
          const g = ctx.createGain();
          bp.type = 'bandpass';
          bp.frequency.setValueAtTime(360, st);
          bp.frequency.exponentialRampToValueAtTime(980, st + 0.15);
          bp.frequency.exponentialRampToValueAtTime(300, st + 0.36);
          bp.Q.value = 1.5;
          g.gain.setValueAtTime(0.0001, st);
          g.gain.linearRampToValueAtTime(0.28 - i * 0.04, st + 0.13);
          g.gain.exponentialRampToValueAtTime(0.0001, st + 0.4);
          src.connect(bp);
          bp.connect(g);
          g.connect(dry);
          src.start(st);
          src.stop(st + 0.44);
        }
        break;
      }

      case 'gabriel_fanfare': {
        setWet(0.68);
        [
          { f: 523.25, at: 0, d: 0.26 },
          { f: 659.25, at: 0.26, d: 0.26 },
          { f: 783.99, at: 0.52, d: 0.34 },
          { f: 1046.5, at: 0.88, d: 1.75 },
        ].forEach(({ f, at, d }) => {
          this.playBrassNote(ctx, dry, f, t + at, d, 0.18, register);
        });
        break;
      }

      case 'stardust_miracle': {
        setWet(0.85);
        [784, 880, 1046.5, 1174.66, 1318.5, 1567.98, 1760, 2093, 2349.32, 2637.02, 3135.96].forEach((f, idx) => {
          this.playBellModal(ctx, dry, f, t + idx * 0.11, 1.3, 0.08, register);
        });
        break;
      }

      case 'blessing_harp': {
        setWet(0.68);
        [261.63, 329.63, 392.0, 523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, idx) => {
          this.playPluckedString(ctx, dry, f, t + idx * 0.14, 1.9, 0.17, register);
        });
        break;
      }

      // ==================== IV. PASTERZE, NOC I REALISTYCZNE ZWIERZĘTA ====================

      case 'winter_wind': {
        setWet(0.5);
        const src = register(this.createNoiseSource(ctx));
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.Q.value = 3.8;
        bp.frequency.setValueAtTime(250, t);
        bp.frequency.linearRampToValueAtTime(620, t + 1.8);
        bp.frequency.linearRampToValueAtTime(230, t + 3.6);
        bp.frequency.linearRampToValueAtTime(420, t + 4.9);

        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.32, t + 0.9);
        g.gain.setValueAtTime(0.28, t + 3.7);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 4.95);

        src.connect(bp);
        bp.connect(g);
        g.connect(dry);
        src.start(t);
        src.stop(t + 5.0);
        break;
      }

      case 'campfire_crackle': {
        setWet(0.22);
        const rumble = register(this.createNoiseSource(ctx));
        const lp = ctx.createBiquadFilter();
        const rg = ctx.createGain();
        lp.type = 'lowpass';
        lp.frequency.value = 240;
        rg.gain.setValueAtTime(0.0001, t);
        rg.gain.linearRampToValueAtTime(0.25, t + 0.35);
        rg.gain.setValueAtTime(0.23, t + 3.9);
        rg.gain.exponentialRampToValueAtTime(0.0001, t + 4.45);
        rumble.connect(lp);
        lp.connect(rg);
        rg.connect(dry);
        rumble.start(t);
        rumble.stop(t + 4.5);

        for (let i = 0; i < 28; i++) {
          const st = t + 0.08 + Math.random() * 4.1;
          const pop = register(this.createNoiseSource(ctx));
          const hp = ctx.createBiquadFilter();
          const pg = ctx.createGain();
          hp.type = 'bandpass';
          hp.frequency.value = 1700 + Math.random() * 3400;
          hp.Q.value = 3.2;
          pg.gain.setValueAtTime(0.2 + Math.random() * 0.28, st);
          pg.gain.exponentialRampToValueAtTime(0.0001, st + 0.02 + Math.random() * 0.03);
          pop.connect(hp);
          hp.connect(pg);
          pg.connect(dry);
          pop.start(st);
          pop.stop(st + 0.06);
        }
        break;
      }

      case 'shepherd_flute': {
        setWet(0.55);
        [
          { f: 587.33, at: 0, d: 0.45 },
          { f: 659.25, at: 0.46, d: 0.45 },
          { f: 783.99, at: 0.92, d: 0.7 },
          { f: 659.25, at: 1.65, d: 0.42 },
          { f: 587.33, at: 2.1, d: 0.55 },
          { f: 440.0, at: 2.68, d: 1.0 },
        ].forEach(({ f, at, d }) => {
          this.playBreathFluteNote(ctx, dry, f, t + at, d, 0.24, register);
        });
        break;
      }

      // FIXED: Realistic sheep bleat ("Mee-e-e-eh") with natural 165Hz chest pitch + 11.5Hz amplitude tremolo
      case 'sheep_bleat': {
        setWet(0.32);
        // Soft lip "b/m" plosive at onset
        this.playWoodImpact(ctx, dry, t, 140, 0.14, register);
        this.playOrganicVocal(
          ctx,
          dry,
          {
            startTime: t + 0.015,
            duration: 1.25,
            f0Start: 175,
            f0Peak: 186,
            f0End: 152,
            f1: [620, 560],
            f2: [1480, 1320],
            f3: 2350,
            tremoloHz: 11.5,
            tremoloDepth: 0.58,
            vibratoHz: 11.5,
            vibratoDepth: 6,
            breathAmount: 0.07,
            warmCutoff: 2300,
            attack: 0.05,
            gain: 0.42,
          },
          register
        );
        break;
      }

      // FIXED: Realistic ox moo ("Mmm-uuuuu") starting closed-mouth nasal then opening vowel
      case 'ox_moo': {
        setWet(0.35);
        this.playOrganicVocal(
          ctx,
          dry,
          {
            startTime: t,
            duration: 2.15,
            f0Start: 82,
            f0Peak: 102,
            f0End: 74,
            f1: [240, 440],
            f2: [580, 860],
            f3: 1450,
            vibratoHz: 4.0,
            vibratoDepth: 2.5,
            breathAmount: 0.04,
            warmCutoff: 1250,
            attack: 0.22,
            gain: 0.48,
          },
          register
        );
        break;
      }

      // FIXED: Realistic donkey bray ("iii-AAAAH, iii-AAAAH") with audible inward breath gasp
      case 'donkey_bray': {
        setWet(0.3);
        const phases = [
          { at: 0.0, d: 0.34, f0Start: 270, f0End: 490, f1: [380, 460] as [number, number], f2: [1350, 1750] as [number, number], breath: 0.18 },
          { at: 0.36, d: 0.56, f0Start: 420, f0End: 175, f1: [760, 540] as [number, number], f2: [1280, 980] as [number, number], breath: 0.09 },
          { at: 0.98, d: 0.3, f0Start: 265, f0End: 460, f1: [380, 460] as [number, number], f2: [1350, 1700] as [number, number], breath: 0.16 },
          { at: 1.3, d: 0.7, f0Start: 390, f0End: 155, f1: [740, 510] as [number, number], f2: [1220, 920] as [number, number], breath: 0.08 },
        ];
        phases.forEach((p) => {
          this.playOrganicVocal(
            ctx,
            dry,
            {
              startTime: t + p.at,
              duration: p.d,
              f0Start: p.f0Start,
              f0End: p.f0End,
              f1: p.f1,
              f2: p.f2,
              f3: 2300,
              breathAmount: p.breath,
              warmCutoff: 2500,
              attack: 0.04,
              gain: 0.36,
            },
            register
          );
        });
        break;
      }

      // FIXED: Realistic rooster crow ("Ku-ku-ry-kuuu!") with natural pitch contour & warm vocal formants
      case 'rooster_crow': {
        setWet(0.38);
        const syllables = [
          { at: 0.0, d: 0.14, f0Start: 360, f0End: 440, f1: [520, 620] as [number, number], f2: [1200, 1450] as [number, number] },
          { at: 0.17, d: 0.14, f0Start: 400, f0End: 490, f1: [560, 660] as [number, number], f2: [1250, 1500] as [number, number] },
          { at: 0.35, d: 0.21, f0Start: 520, f0End: 710, f1: [680, 820] as [number, number], f2: [1450, 1680] as [number, number] },
          { at: 0.6, d: 1.18, f0Start: 740, f0Peak: 780, f0End: 380, f1: [820, 560] as [number, number], f2: [1650, 1180] as [number, number] },
        ];
        syllables.forEach((s, i) => {
          this.playOrganicVocal(
            ctx,
            dry,
            {
              startTime: t + s.at,
              duration: s.d,
              f0Start: s.f0Start,
              f0Peak: s.f0Peak,
              f0End: s.f0End,
              f1: s.f1,
              f2: s.f2,
              f3: 2600,
              tremoloHz: i === 3 ? 16 : 0,
              tremoloDepth: i === 3 ? 0.22 : 0,
              breathAmount: 0.08,
              warmCutoff: 2900,
              attack: 0.03,
              gain: 0.36,
            },
            register
          );
        });
        break;
      }

      case 'pasture_bells': {
        setWet(0.45);
        [0, 0.34, 0.62, 1.08, 1.44, 1.88, 2.25, 2.7].forEach((at, i) => {
          const base = i % 2 === 0 ? 523.25 : 659.25;
          this.playBellModal(ctx, dry, base, t + at, 0.65, 0.14, register);
        });
        break;
      }

      case 'snow_steps': {
        setWet(0.18);
        for (let i = 0; i < 6; i++) {
          const st = t + i * 0.45;
          const src = register(this.createNoiseSource(ctx));
          const hp = ctx.createBiquadFilter();
          const g = ctx.createGain();
          hp.type = 'bandpass';
          hp.frequency.setValueAtTime(2200 + (i % 2) * 400, st);
          hp.Q.value = 1.6;
          g.gain.setValueAtTime(0.0001, st);
          g.gain.linearRampToValueAtTime(0.28, st + 0.035);
          g.gain.exponentialRampToValueAtTime(0.0001, st + 0.21);
          src.connect(hp);
          hp.connect(g);
          g.connect(dry);
          src.start(st);
          src.stop(st + 0.24);
          this.playWoodImpact(ctx, dry, st, 85, 0.16, register);
        }
        break;
      }

      // ==================== V. DWÓR HERODA, DIABŁY I BURZA ====================

      case 'evil_laugh': {
        setWet(0.58);
        this.playEvilLaughPhrase(ctx, dry, t, register);
        break;
      }

      case 'herod_gong': {
        setWet(0.85);
        this.playBellModal(ctx, dry, 110.0, t, 4.5, 0.34, register);
        const shimmer = register(this.createNoiseSource(ctx));
        const bp = ctx.createBiquadFilter();
        const sg = ctx.createGain();
        bp.type = 'bandpass';
        bp.frequency.value = 1400;
        bp.Q.value = 1.2;
        sg.gain.setValueAtTime(0.24, t);
        sg.gain.exponentialRampToValueAtTime(0.0001, t + 1.8);
        shimmer.connect(bp);
        bp.connect(sg);
        sg.connect(dry);
        shimmer.start(t);
        shimmer.stop(t + 1.85);
        break;
      }

      case 'roman_march': {
        setWet(0.35);
        for (let i = 0; i < 6; i++) {
          const st = t + i * 0.5;
          this.playWoodImpact(ctx, dry, st, 92, 0.38, register);
          const clink = register(this.createNoiseSource(ctx));
          const hp = ctx.createBiquadFilter();
          const cg = ctx.createGain();
          hp.type = 'bandpass';
          hp.frequency.value = 3400;
          hp.Q.value = 5.5;
          cg.gain.setValueAtTime(0.14, st + 0.02);
          cg.gain.exponentialRampToValueAtTime(0.0001, st + 0.12);
          clink.connect(hp);
          hp.connect(cg);
          cg.connect(dry);
          clink.start(st + 0.02);
          clink.stop(st + 0.14);
        }
        break;
      }

      case 'sword_draw': {
        setWet(0.45);
        const src = register(this.createNoiseSource(ctx));
        const bp = ctx.createBiquadFilter();
        const g = ctx.createGain();
        bp.type = 'bandpass';
        bp.Q.value = 10;
        bp.frequency.setValueAtTime(1600, t);
        bp.frequency.exponentialRampToValueAtTime(6200, t + 0.42);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.36, t + 0.09);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
        src.connect(bp);
        bp.connect(g);
        g.connect(dry);
        src.start(t);
        src.stop(t + 0.95);
        register(this.playTone(ctx, dry, 2650, t + 0.06, 0.85, 'sine', 0.1, 0.02, 3150));
        break;
      }

      case 'hell_fire': {
        setWet(0.42);
        const src = register(this.createNoiseSource(ctx));
        const lp = ctx.createBiquadFilter();
        const g = ctx.createGain();
        lp.type = 'bandpass';
        lp.frequency.setValueAtTime(220, t);
        lp.frequency.exponentialRampToValueAtTime(1050, t + 0.7);
        lp.frequency.exponentialRampToValueAtTime(320, t + 3.4);
        lp.Q.value = 1.6;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.4, t + 0.25);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 3.5);
        src.connect(lp);
        lp.connect(g);
        g.connect(dry);
        src.start(t);
        src.stop(t + 3.55);
        register(this.playTone(ctx, dry, 70, t, 3.2, 'triangle', 0.12, 0.3, 52));
        break;
      }

      case 'devil_chains': {
        setWet(0.45);
        for (let i = 0; i < 16; i++) {
          const st = t + i * 0.13 + Math.random() * 0.04;
          const freq = 1350 + Math.random() * 2300;
          register(this.playTone(ctx, dry, freq, st, 0.18, 'triangle', 0.1, 0.003));
          register(this.playTone(ctx, dry, freq * 1.62, st, 0.16, 'sine', 0.1, 0.003));
        }
        break;
      }

      case 'thunder_storm': {
        setWet(0.75);
        const crack = register(this.createNoiseSource(ctx));
        const hp = ctx.createBiquadFilter();
        const cg = ctx.createGain();
        hp.type = 'highpass';
        hp.frequency.value = 950;
        cg.gain.setValueAtTime(0.48, t);
        cg.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
        crack.connect(hp);
        hp.connect(cg);
        cg.connect(dry);
        crack.start(t);
        crack.stop(t + 0.26);

        const rumble = register(this.createNoiseSource(ctx));
        const lp = ctx.createBiquadFilter();
        const rg = ctx.createGain();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(360, t + 0.05);
        lp.frequency.exponentialRampToValueAtTime(72, t + 3.7);
        rg.gain.setValueAtTime(0.0001, t);
        rg.gain.linearRampToValueAtTime(0.52, t + 0.12);
        rg.gain.exponentialRampToValueAtTime(0.0001, t + 3.85);
        rumble.connect(lp);
        lp.connect(rg);
        rg.connect(dry);
        rumble.start(t);
        rumble.stop(t + 3.9);
        break;
      }

      case 'night_owl': {
        setWet(0.78);
        this.playBreathFluteNote(ctx, dry, 415, t, 0.42, 0.22, register);
        this.playBreathFluteNote(ctx, dry, 405, t + 0.72, 0.26, 0.16, register);
        this.playBreathFluteNote(ctx, dry, 385, t + 1.04, 1.15, 0.24, register);
        break;
      }

      // ==================== VI. PODRÓŻ, GOSPODA I DARY ====================

      case 'desert_caravan': {
        setWet(0.5);
        for (let i = 0; i < 6; i++) {
          const st = t + i * 0.64;
          this.playWoodImpact(ctx, dry, st, 88, 0.22, register);
          this.playBellModal(ctx, dry, 440, st + 0.04, 0.65, 0.12, register);
        }
        break;
      }

      case 'sleigh_bells': {
        setWet(0.45);
        for (let i = 0; i < 8; i++) {
          const st = t + i * 0.38;
          [2600, 3150, 3920, 4450].forEach((f) => {
            register(this.playTone(ctx, dry, f + Math.random() * 140, st, 0.24, 'sine', 0.065, 0.004));
          });
        }
        break;
      }

      case 'door_knock': {
        setWet(0.32);
        [0, 0.38, 0.76].forEach((at) => {
          this.playWoodImpact(ctx, dry, t + at, 145, 0.5, register);
        });
        break;
      }

      // FIXED: Realistic stick-slip wood door creak using rapid wooden impulse bursts
      case 'barn_door_creak': {
        setWet(0.45);
        let cursor = 0.05;
        for (let i = 0; i < 38; i++) {
          const rate = 0.04 + Math.sin(i * 0.25) * 0.02 + (i > 22 ? 0.025 : 0);
          cursor += Math.max(0.022, rate);
          if (cursor > 2.25) break;
          const body = 240 + Math.sin(i * 0.35) * 90;
          this.playWoodImpact(ctx, dry, t + cursor, body, 0.16 + (i % 3) * 0.03, register);
        }
        break;
      }

      case 'door_slam': {
        setWet(0.42);
        this.playWoodImpact(ctx, dry, t, 108, 0.58, register);
        const burst = register(this.createNoiseSource(ctx));
        const lp = ctx.createBiquadFilter();
        const bg = ctx.createGain();
        lp.type = 'lowpass';
        lp.frequency.value = 850;
        bg.gain.setValueAtTime(0.42, t);
        bg.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
        burst.connect(lp);
        lp.connect(bg);
        bg.connect(dry);
        burst.start(t);
        burst.stop(t + 0.22);
        break;
      }

      case 'gold_coins': {
        setWet(0.4);
        for (let i = 0; i < 14; i++) {
          const st = t + i * 0.1 + Math.random() * 0.04;
          const base = 2400 + Math.random() * 1900;
          register(this.playTone(ctx, dry, base, st, 0.45, 'sine', 0.12, 0.003));
          register(this.playTone(ctx, dry, base * 1.49, st, 0.32, 'sine', 0.08, 0.003));
        }
        break;
      }

      case 'horse_hooves': {
        setWet(0.28);
        for (let i = 0; i < 4; i++) {
          const base = t + i * 0.72;
          [0, 0.16, 0.34].forEach((offset, step) => {
            const freq = step === 0 ? 270 : step === 1 ? 330 : 230;
            this.playWoodImpact(ctx, dry, base + offset, freq, 0.32, register);
          });
        }
        break;
      }

      case 'kings_fanfare': {
        setWet(0.68);
        [
          { f: 392.0, at: 0, d: 0.28 },
          { f: 523.25, at: 0.3, d: 0.28 },
          { f: 587.33, at: 0.6, d: 0.28 },
          { f: 783.99, at: 0.92, d: 0.5 },
          { f: 659.25, at: 1.45, d: 0.28 },
          { f: 783.99, at: 1.75, d: 1.35 },
        ].forEach(({ f, at, d }) => {
          this.playBrassNote(ctx, dry, f, t + at, d, 0.17, register);
          this.playBrassNote(ctx, dry, f * 0.5, t + at, d, 0.12, register);
        });
        break;
      }

      // ==================== VII. NARODZINY, KOŚCIÓŁ I KOLĘDY ====================

      // FIXED: Realistic newborn infant cry ("łeee-eh ... [breath] ... łeee-aaah")
      case 'baby_cry': {
        setWet(0.45);
        const cries = [
          { at: 0.0, d: 0.68, f0Start: 390, f0Peak: 485, f0End: 355, f1: [580, 860] as [number, number], f2: [1250, 1680] as [number, number] },
          { at: 0.92, d: 0.72, f0Start: 405, f0Peak: 505, f0End: 365, f1: [600, 900] as [number, number], f2: [1300, 1720] as [number, number] },
          { at: 1.88, d: 0.62, f0Start: 375, f0Peak: 445, f0End: 330, f1: [560, 740] as [number, number], f2: [1200, 1450] as [number, number] },
        ];
        cries.forEach((c, idx) => {
          // Soft audible baby inhalation gasp before 2nd & 3rd cry
          if (idx > 0) {
            const gasp = register(this.createNoiseSource(ctx));
            const gbp = ctx.createBiquadFilter();
            const gg = ctx.createGain();
            gbp.type = 'bandpass';
            gbp.frequency.value = 1350;
            gbp.Q.value = 1.6;
            const gst = t + c.at - 0.18;
            gg.gain.setValueAtTime(0.0001, gst);
            gg.gain.linearRampToValueAtTime(0.08, gst + 0.07);
            gg.gain.exponentialRampToValueAtTime(0.0001, gst + 0.16);
            gasp.connect(gbp);
            gbp.connect(gg);
            gg.connect(dry);
            gasp.start(gst);
            gasp.stop(gst + 0.18);
          }

          this.playOrganicVocal(
            ctx,
            dry,
            {
              startTime: t + c.at,
              duration: c.d,
              f0Start: c.f0Start,
              f0Peak: c.f0Peak,
              f0End: c.f0End,
              f1: c.f1,
              f2: c.f2,
              f3: 2700,
              vibratoHz: 5.5,
              vibratoDepth: 6,
              tremoloHz: 8.5,
              tremoloDepth: 0.16,
              breathAmount: 0.09,
              warmCutoff: 2450,
              attack: 0.09,
              gain: 0.36,
            },
            register
          );
        });
        break;
      }

      case 'midnight_bell': {
        setWet(0.85);
        this.playBellModal(ctx, dry, 220.0, t, 4.6, 0.32, register);
        this.playBellModal(ctx, dry, 220.0, t + 1.85, 3.6, 0.3, register);
        break;
      }

      case 'altar_bells': {
        setWet(0.62);
        [0, 0.35, 0.7, 1.25, 1.55].forEach((at, i) => {
          const base = i % 2 === 0 ? 1567.98 : 1975.53;
          this.playBellModal(ctx, dry, base, t + at, 0.85, 0.18, register);
        });
        break;
      }

      case 'church_organ': {
        setWet(0.85);
        [130.81, 196.0, 261.63, 329.63, 392.0, 523.25].forEach((f) => {
          this.playStringVoice(ctx, dry, f, t, 4.4, 0.065, 0.32, 3.8, register);
        });
        break;
      }

      case 'wafer_blessing': {
        setWet(0.8);
        [523.25, 659.25, 783.99, 987.77].forEach((f, i) => {
          this.playStringVoice(ctx, dry, f, t + i * 0.22, 2.5, 0.065, 0.45, 2.4, register);
        });
        break;
      }

      case 'carol_silent_night': {
        setWet(0.6);
        [
          { f: 523.25, at: 0.0, d: 0.35 },
          { f: 523.25, at: 0.38, d: 0.35 },
          { f: 587.33, at: 0.76, d: 0.35 },
          { f: 659.25, at: 1.14, d: 0.75 },
          { f: 523.25, at: 2.0, d: 0.35 },
          { f: 523.25, at: 2.38, d: 0.35 },
          { f: 587.33, at: 2.76, d: 0.35 },
          { f: 659.25, at: 3.14, d: 0.75 },
          { f: 783.99, at: 3.95, d: 0.6 },
        ].forEach(({ f, at, d }) => {
          this.playBellModal(ctx, dry, f, t + at, d + 0.3, 0.14, register);
        });
        break;
      }

      case 'carol_god_is_born': {
        setWet(0.65);
        [
          { f: 392.0, at: 0.0, d: 0.45 },
          { f: 523.25, at: 0.48, d: 0.42 },
          { f: 493.88, at: 0.92, d: 0.28 },
          { f: 523.25, at: 1.22, d: 0.28 },
          { f: 587.33, at: 1.52, d: 0.45 },
          { f: 392.0, at: 2.0, d: 0.6 },
          { f: 659.25, at: 2.65, d: 0.45 },
          { f: 587.33, at: 3.12, d: 0.35 },
          { f: 523.25, at: 3.5, d: 0.65 },
        ].forEach(({ f, at, d }) => {
          this.playBrassNote(ctx, dry, f, t + at, d, 0.12, register);
          this.playStringVoice(ctx, dry, f * 0.5, t + at, d + 0.1, 0.07, 0.04, 2.8, register);
        });
        break;
      }

      // ==================== VIII. TEATR, KURTYNA I EFEKTY KOMICZNE ====================

      case 'theatre_gongs': {
        setWet(0.75);
        [0, 1.05, 2.1].forEach((at) => {
          this.playBellModal(ctx, dry, 293.66, t + at, 1.75, 0.25, register);
        });
        break;
      }

      case 'curtain_open': {
        setWet(0.38);
        const src = register(this.createNoiseSource(ctx));
        const bp = ctx.createBiquadFilter();
        const g = ctx.createGain();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(520, t);
        bp.frequency.linearRampToValueAtTime(980, t + 1.2);
        bp.Q.value = 1.2;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.28, t + 0.35);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 2.15);
        src.connect(bp);
        bp.connect(g);
        g.connect(dry);
        src.start(t);
        src.stop(t + 2.2);

        for (let i = 0; i < 9; i++) {
          register(this.playTone(ctx, dry, 1950 + i * 75, t + 0.14 + i * 0.19, 0.12, 'sine', 0.04, 0.005));
        }
        break;
      }

      // FIXED: Warmer, denser stereo crowd applause without harsh spikes
      case 'audience_applause': {
        setWet(0.55);
        const bed = register(this.createNoiseSource(ctx));
        const bp = ctx.createBiquadFilter();
        const bg = ctx.createGain();
        bp.type = 'bandpass';
        bp.frequency.value = 1100;
        bp.Q.value = 0.6;
        bg.gain.setValueAtTime(0.0001, t);
        bg.gain.linearRampToValueAtTime(0.3, t + 0.65);
        bg.gain.setValueAtTime(0.26, t + 3.2);
        bg.gain.exponentialRampToValueAtTime(0.0001, t + 4.45);
        bed.connect(bp);
        bp.connect(bg);
        bg.connect(dry);
        bed.start(t);
        bed.stop(t + 4.5);

        for (let i = 0; i < 65; i++) {
          const st = t + 0.1 + Math.random() * 4.0;
          const clap = register(this.createNoiseSource(ctx));
          const chp = ctx.createBiquadFilter();
          const cg = ctx.createGain();
          chp.type = 'bandpass';
          chp.frequency.value = 750 + Math.random() * 1450;
          chp.Q.value = 1.3;
          cg.gain.setValueAtTime(0.09 + Math.random() * 0.09, st);
          cg.gain.exponentialRampToValueAtTime(0.0001, st + 0.045);
          clap.connect(chp);
          chp.connect(cg);
          cg.connect(dry);
          clap.start(st);
          clap.stop(st + 0.055);
        }
        break;
      }

      case 'dramatic_sting': {
        setWet(0.6);
        [
          { at: 0, freqs: [196, 233.08, 293.66], d: 0.25 },
          { at: 0.28, freqs: [185, 220, 277.18], d: 0.25 },
          { at: 0.56, freqs: [174.61, 207.65, 261.63, 329.63], d: 1.2 },
        ].forEach(({ at, freqs, d }) => {
          freqs.forEach((f) => {
            this.playBrassNote(ctx, dry, f, t + at, d, 0.1, register);
          });
        });
        break;
      }

      case 'clumsy_fall': {
        setWet(0.32);
        register(this.playTone(ctx, dry, 1100, t, 0.85, 'sine', 0.24, 0.02, 180));
        this.playTimpaniHit(ctx, dry, 105, t + 0.86, 0.5, 0.44, register);
        break;
      }

      case 'tada_punchline': {
        setWet(0.5);
        this.playBrassNote(ctx, dry, 523.25, t, 0.18, 0.13, register);
        [523.25, 659.25, 783.99, 1046.5].forEach((f) => {
          this.playBrassNote(ctx, dry, f, t + 0.22, 1.1, 0.11, register);
        });
        break;
      }

      default: {
        register(this.playTone(ctx, dry, 440, t, 0.6, 'sine', 0.2, 0.02));
      }
    }

    return () => {
      stoppables.forEach((node) => {
        try {
          node.stop();
        } catch {
          // already stopped
        }
      });
    };
  }
}

export const audioEngine = new JaselkaAudioEngine();
