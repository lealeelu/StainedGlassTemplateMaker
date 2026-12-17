/** A small in-page modal, used instead of the browser's prompt() and confirm(). */

export interface DialogButton<T extends string> {
  value: T;
  label: string;
  kind?: 'primary' | 'danger' | 'plain';
}

export interface DialogOptions<T extends string> {
  title: string;
  message: string;
  /** Show a text box, filled with this value. Its text comes back as `text`. */
  input?: { value: string; label: string };
  buttons: DialogButton<T>[];
  /** Button pressed by Enter. Escape always cancels. */
  defaultValue?: T;
}

/** Resolves with the button pressed (null for Escape or the close button) and the text box's text. */
export function showDialog<T extends string>(opts: DialogOptions<T>): Promise<{ value: T | null; text: string }> {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'modal';

    const h = document.createElement('h3');
    h.textContent = opts.title;
    const p = document.createElement('p');
    p.textContent = opts.message;
    dialog.append(h, p);

    let input: HTMLInputElement | null = null;
    if (opts.input) {
      const label = document.createElement('label');
      label.className = 'modal-field';
      label.textContent = opts.input.label;
      input = document.createElement('input');
      input.type = 'text';
      input.value = opts.input.value;
      input.maxLength = 80;
      label.append(input);
      dialog.append(label);
    }

    const row = document.createElement('div');
    row.className = 'modal-buttons';
    let done = false;
    const finish = (value: T | null) => {
      if (done) return;
      done = true;
      dialog.close();
      dialog.remove();
      resolve({ value, text: input?.value.trim() ?? '' });
    };
    for (const b of opts.buttons) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = b.label;
      btn.className = `button ${b.kind === 'danger' ? 'danger' : b.kind === 'plain' ? 'secondary' : ''}`;
      btn.addEventListener('click', () => finish(b.value));
      row.append(btn);
    }
    dialog.append(row);

    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      finish(null);
    });
    dialog.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && opts.defaultValue && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        finish(opts.defaultValue);
      }
    });
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) finish(null); // click on the backdrop
    });

    document.body.append(dialog);
    dialog.showModal();
    if (input) {
      input.focus();
      input.select();
    }
  });
}
