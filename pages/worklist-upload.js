// worklist-upload.js — files on their way to a story: a small tray with each file's progress, Cancel
// and Try again. It stays while the reader goes on to other stories. Used by worklist.js.

import { uploadAttachment } from '../shared/api.js';

/**
 * @param {Object} o
 *   el                the tray
 *   esc, icon, size   worklist.js's helpers
 *   toast(text)
 *   added(id, file, last)   a file is on story `id`; `last`: no other file is waiting for that story
 * @returns {{ add(id: string, files: File[]): void }}
 */
export function createUploads({ el, esc, icon, size, toast, added }) {
  const jobs = [];      // { id, file, li, state: 'wait' | 'up' | 'bad', stop }: only what isn't on its story yet
  let done = [];        // what this round brought over, for the sentence at the end
  let running = false;

  el.innerHTML = '<h3></h3><ul></ul>';
  const [head, list] = el.children;
  const waiting = () => jobs.filter(j => j.state !== 'bad');

  function paintHead() {
    const left = waiting().length;
    el.hidden = !jobs.length;
    head.textContent = left ? `Adding files · ${done.length + 1} of ${done.length + left}` : jobs.length === 1 ? "A file wasn't added" : `${jobs.length} files weren't added`;
  }
  function paint(j, part = 0) {
    const { file, li, id } = j, bar = li.querySelector('.meter');
    li.classList.toggle('failed', j.state === 'bad');
    li.querySelector('small').textContent = `#${id} · ${j.state === 'wait' ? `${size(file.size)}, waiting` : j.state === 'bad' ? j.why : part < 1 ? `${size(Math.round(file.size * part))} of ${size(file.size)}` : 'almost there…'}`;
    li.querySelector('[data-up="again"]').hidden = j.state !== 'bad';
    li.querySelector('[data-up="stop"]').hidden = j.state === 'up' && part === 1;   // all sent: OpenProject may already have it
    bar.hidden = j.state === 'bad';
    bar.setAttribute('aria-valuenow', Math.round(part * 100));
    bar.firstElementChild.style.transform = `scaleX(${part})`;
  }
  function drop(j) { jobs.splice(jobs.indexOf(j), 1); j.li.remove(); paintHead(); }

  /** One file at a time: OpenProject writes each into the story's history. */
  async function run() {
    if (running) return;
    running = true;
    for (let j; (j = jobs.find(x => x.state === 'wait'));) {
      const stop = new AbortController();
      j.state = 'up'; j.stop = () => stop.abort();
      paint(j); paintHead();
      try {
        const file = await uploadAttachment(j.id, j.file, { signal: stop.signal, onProgress: part => paint(j, part) });
        done.push(j);
        drop(j);
        added(j.id, file, !waiting().some(x => x.id === j.id));
      } catch (e) {
        if (stop.signal.aborted) drop(j);
        else { j.state = 'bad'; j.why = e.message; paint(j); }
      }
    }
    running = false;
    if (done.length) {
      const to = [...new Set(done.map(j => `#${j.id}`))].join(', ');
      toast(`${done.length === 1 ? done[0].file.name : `${done.length} files`} added to ${to}`);
      done = [];
    }
    paintHead();
  }

  list.addEventListener('click', e => {
    const b = e.target.closest('[data-up]'), j = b && jobs.find(x => x.li.contains(b));
    if (!j) return;
    if (b.dataset.up === 'again') { j.state = 'wait'; paint(j); run(); }
    else if (j.state === 'up') j.stop();
    else drop(j);
  });
  // Leaving the page would cut an upload off: Chrome asks first.
  addEventListener('beforeunload', e => { if (waiting().length) e.preventDefault(); });

  return {
    add(id, files) {
      for (const file of files) {
        const li = document.createElement('li');
        li.innerHTML = `${icon('i-file')}<div><b title="${esc(file.name)}">${esc(file.name)}</b><small></small></div><button type="button" class="link" data-up="again">Try again</button><button type="button" class="x" data-up="stop" aria-label="Remove ${esc(file.name)}" title="Remove">${icon('i-close')}</button><span class="meter" role="progressbar" aria-label="${esc(file.name)}" aria-valuemin="0" aria-valuemax="100"><i></i></span>`;
        const j = { id, file, li, state: 'wait' };
        jobs.push(j); list.append(li); paint(j);
      }
      paintHead();
      run();
    },
  };
}
