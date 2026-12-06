// UI round 4 (#10): Settings > Theme (the menus: Light, Dark, System) and Island style (the 3D world's
// colors: presets, or Custom with live color pickers). Both are saved in the settings store.
import { useEffect, useRef, useState } from 'react';
import type { IslandColors, UiTheme } from '@atlas/core/api';
import { Icon } from '../icons';
import { Tap } from '../HapticTap';
import { updateSettings, useStore } from '../store';
import { PALETTE_ORDER } from '../../world/palettes';
import type { PaletteId } from '../../world/types';
import { AUTO_DARK, AUTO_LIGHT, ISLAND_COLOR_KEYS, ISLAND_PRESETS, colorsOf, islandOf, previewIsland, themeOf, useLook } from './look';

const THEMES: { id: UiTheme; label: string }[] = [
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
  { id: 'system', label: 'System' },
];

function Info({ text }: { text: string }) {
  return (
    <span className="info ui4-info" tabIndex={0} role="img" aria-label={text} title={text}>
      <Icon.info />
    </span>
  );
}

/** One custom color: a dot that opens the system color picker; the island previews while you pick. */
function ColorRow({ k, label, colors, onPick }: { k: keyof IslandColors; label: string; colors: IslandColors; onPick: (c: IslandColors, commit: boolean) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const latest = useRef(colors);
  latest.current = colors;
  // `change` fires when the picker closes: that's when the color is saved
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const f = () => onPick({ ...latest.current, [k]: el.value }, true);
    el.addEventListener('change', f);
    return () => el.removeEventListener('change', f);
  }, [k, onPick]);
  return (
    <label className="ui4-crow">
      <span className="t">{label}</span>
      <span className="ui4-cdot" style={{ background: colors[k] }}>
        <input ref={ref} type="color" value={colors[k]} onChange={(e) => onPick({ ...latest.current, [k]: e.target.value }, false)} aria-label={label} />
      </span>
    </label>
  );
}

export function Appearance() {
  const st = useStore();
  const s = st.settings;
  const theme = themeOf(s);
  const style = islandOf(s);
  const look = useLook(s);
  const shown = look.island.id; // the preset on screen (auto resolves by theme)
  const [draft, setDraft] = useState<IslandColors | null>(null);
  const custom = style === 'custom';
  const colors = draft ?? s?.islandCustom ?? colorsOf(shown);
  // leaving Settings or switching away drops an unsaved preview
  useEffect(() => () => previewIsland(null), []);

  const pickPreset = (id: string) => {
    previewIsland(null);
    setDraft(null);
    const patch: Parameters<typeof updateSettings>[0] = { islandStyle: id };
    // keep the old palette field in step for older clients
    if ((PALETTE_ORDER as string[]).includes(id)) patch.palette = id as PaletteId;
    updateSettings(patch);
  };
  const pickCustom = () => {
    const c = s?.islandCustom ?? colorsOf(shown);
    updateSettings({ islandStyle: 'custom', islandCustom: c });
  };
  const onPick = (c: IslandColors, commit: boolean) => {
    setDraft(c);
    previewIsland(c);
    if (commit) {
      updateSettings({ islandStyle: 'custom', islandCustom: c });
      previewIsland(null);
      setDraft(null);
    }
  };
  const autoName = (dark: boolean) => ISLAND_PRESETS.find((p) => p.id === (dark ? AUTO_DARK : AUTO_LIGHT))?.name ?? '';

  return (
    <div className="ui4-look">
      <div className="pp-h">
        Theme
        <Info text="Menus and panels only. The island keeps its own style." />
      </div>
      <div className="seg three pp-seg" role="radiogroup" aria-label="Theme">
        <span className="thumb" style={{ transform: `translateX(${THEMES.findIndex((t) => t.id === theme) * 100}%)` }} />
        {THEMES.map((t) => (
          <Tap key={t.id} role="radio" aria-checked={theme === t.id} onClick={() => updateSettings({ theme: t.id })}>
            {t.label}
          </Tap>
        ))}
      </div>
      <div className="pp-h">
        Island style
        <Info text={`The 3D island's colors. Auto follows the theme (${autoName(false)} with Light, ${autoName(true)} with Dark).`} />
      </div>
      <div className="ui4-swatches" role="radiogroup" aria-label="Island style">
        <Tap className={`ui4-sw${style === 'auto' ? ' on' : ''}`} role="radio" aria-checked={style === 'auto'} onClick={() => pickPreset('auto')} title="Follows the theme">
          <span className="dot auto" />
          <span className="n">Auto</span>
        </Tap>
        {ISLAND_PRESETS.map((p) => (
          <Tap key={p.id} className={`ui4-sw${style === p.id ? ' on' : ''}`} role="radio" aria-checked={style === p.id} onClick={() => pickPreset(p.id)} title={p.name}>
            <span className="dot" style={{ background: `conic-gradient(${p.swatch[3]} 0 25%, ${p.swatch[2]} 0 40%, ${p.swatch[0]} 0 72%, ${p.swatch[1]} 0)` }} />
            <span className="n">{p.name}</span>
          </Tap>
        ))}
        <Tap className={`ui4-sw${custom ? ' on' : ''}`} role="radio" aria-checked={custom} onClick={pickCustom} title="Your own colors">
          <span className="dot custom" style={custom ? { background: `conic-gradient(${colors.water} 0 25%, ${colors.sand} 0 40%, ${colors.landLow} 0 72%, ${colors.landHigh} 0)` } : undefined} />
          <span className="n">Custom</span>
        </Tap>
      </div>
      {custom && (
        <div className="ui4-custom" aria-label="Custom island colors">
          {ISLAND_COLOR_KEYS.map(([k, label]) => (
            <ColorRow key={k} k={k} label={label} colors={colors} onPick={onPick} />
          ))}
          <button className="link ui4-reset" onClick={() => onPick(colorsOf(shown), true)}>
            Reset to {ISLAND_PRESETS.find((p) => p.id === shown)?.name ?? 'preset'}
          </button>
        </div>
      )}
    </div>
  );
}
