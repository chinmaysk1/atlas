// UI6 #4: Undo and Redo as visible buttons (they were Ctrl+Z / Ctrl+Y only, plus some toasts).
import { Icon } from '../icons';
import { Tap } from '../HapticTap';
import { history, redo, undo, useStore } from '../store';

export function UndoBar() {
  useStore(); // every undoable write changes the store, so this re-reads the stack
  const u = history.peekUndo(), r = history.peekRedo();
  return (
    <div className="glass undo-bar" role="group" aria-label="Undo and redo">
      <Tap aria-label={u ? `Undo ${u.label}` : 'Undo'} title={u ? `Undo: ${u.label} (Ctrl+Z)` : 'Nothing to undo (Ctrl+Z)'} disabled={!u} onClick={() => void undo()}>
        <Icon.undo />
      </Tap>
      <hr />
      <Tap className="redo" aria-label={r ? `Redo ${r.label}` : 'Redo'} title={r ? `Redo: ${r.label} (Ctrl+Y)` : 'Nothing to redo (Ctrl+Y)'} disabled={!r} onClick={() => void redo()}>
        <Icon.undo />
      </Tap>
    </div>
  );
}
