/**
 * 10-Second Order Buzzer Controller
 * - Respects browser autoplay restrictions
 * - Plays for exactly 10,000 ms then stops automatically
 * - Can be stopped early if muted or acknowledged
 */

let audioCtx: AudioContext | null = null;
let activeTimer: ReturnType<typeof setTimeout> | null = null;
let pulseInterval: ReturnType<typeof setInterval> | null = null;

function ensureContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  return audioCtx;
}

export async function unlockBuzzerAudio(): Promise<boolean> {
  try {
    const ctx = ensureContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    return ctx.state === 'running';
  } catch {
    return false;
  }
}

export function isBuzzerUnlocked(): boolean {
  return !!audioCtx && audioCtx.state === 'running';
}

export function stopTenSecondBuzzer(): void {
  if (pulseInterval) {
    clearInterval(pulseInterval);
    pulseInterval = null;
  }
  if (activeTimer) {
    clearTimeout(activeTimer);
    activeTimer = null;
  }
}

function playSingleTone(ctx: AudioContext) {
  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.setValueAtTime(1108.73, now + 0.14);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.22, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.36);
  } catch {
    // Ignore transient audio errors
  }
}

/**
 * Starts a buzzer for exactly 10 seconds, then stops automatically.
 * Returns false if browser blocked autoplay (so UI can show "Enable Sound").
 */
export async function playTenSecondBuzzer(): Promise<boolean> {
  const ctx = ensureContext();
  if (!ctx) return false;

  if (ctx.state === 'suspended') {
    try {
      await ctx.resume();
    } catch {
      return false;
    }
  }
  if (ctx.state !== 'running') {
    return false;
  }

  // Reset any previous active buzzer so duration is cleanly 10 seconds
  stopTenSecondBuzzer();

  playSingleTone(ctx);
  pulseInterval = setInterval(() => {
    playSingleTone(ctx);
  }, 650);

  activeTimer = setTimeout(() => {
    stopTenSecondBuzzer();
  }, 10000);

  return true;
}
