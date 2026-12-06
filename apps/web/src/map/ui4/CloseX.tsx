// UI round 4 (#8): one visible ✕ for every mode and overlay. Esc still works wherever it did.
import type { PointerEvent as RPE } from 'react';
import { Icon } from '../icons';
import { Tap } from '../HapticTap';

export function CloseX({ onClick, label = 'Close', className = '' }: { onClick: () => void; label?: string; className?: string }) {
  return (
    <Tap
      type="button"
      className={`ui4-x ${className}`}
      aria-label={label}
      title={`${label} (Esc)`}
      onPointerDown={(e: RPE) => e.stopPropagation()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      <Icon.x />
    </Tap>
  );
}
