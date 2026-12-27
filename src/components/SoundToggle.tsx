import React from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import { setSoundEnabled, useSoundEnabled } from '../utils/sound';

export const SoundSwitchRow: React.FC = () => {
  const on = useSoundEnabled();
  const Icon = on ? Volume2 : VolumeX;
  return (
    <button
      type="button"
      role="switch"
      data-sound="none"
      aria-checked={on}
      onClick={() => setSoundEnabled(!on)}
      className="w-full min-h-14 px-5 text-left flex items-center gap-3 text-base text-ink cursor-pointer"
    >
      <Icon className="w-5 h-5 shrink-0 text-muted" aria-hidden="true" />
      <span className="flex-1">Suara</span>
      <span className="switch" data-on={on} aria-hidden="true" />
    </button>
  );
};

export const SoundButton: React.FC = () => {
  const on = useSoundEnabled();
  const Icon = on ? Volume2 : VolumeX;
  return (
    <button
      type="button"
      aria-pressed={on}
      data-sound="none"
      onClick={() => setSoundEnabled(!on)}
      className="inline-flex items-center justify-center gap-1.5 px-3 text-sm text-muted cursor-pointer"
    >
      <Icon className="w-4 h-4" aria-hidden="true" />
      <span>{on ? 'Suara nyala' : 'Suara mati'}</span>
    </button>
  );
};
