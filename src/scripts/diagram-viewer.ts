// Click-to-expand viewer for rendered diagrams and images: full-screen, with wheel / pinch
// zoom, drag to pan, buttons and keyboard shortcuts. No dependencies.

const MIN = 0.2;
const MAX = 8;

let overlay: HTMLDivElement | null = null;

function buildOverlay() {
  const el = document.createElement('div');
  el.className = 'dv-overlay';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', 'Diagram viewer');
  el.innerHTML = `
    <div class="dv-stage"><div class="dv-canvas"></div></div>
    <div class="dv-toolbar" role="toolbar" aria-label="Zoom controls">
      <button type="button" data-act="out" aria-label="Zoom out" title="Zoom out (−)">−</button>
      <button type="button" data-act="fit" class="dv-pct" aria-label="Fit to screen" title="Fit to screen (0)">100%</button>
      <button type="button" data-act="in" aria-label="Zoom in" title="Zoom in (+)">+</button>
      <span class="dv-sep"></span>
      <button type="button" data-act="close" aria-label="Close" title="Close (Esc)">✕</button>
    </div>
    <p class="dv-hint">Scroll or pinch to zoom · drag to pan · double-click to zoom in · Esc to close</p>`;
  document.body.appendChild(el);
  return el;
}

export function openDiagram(source: SVGSVGElement | HTMLImageElement, trigger?: HTMLElement) {
  overlay ??= buildOverlay();
  const ov = overlay;
  const stage = ov.querySelector<HTMLDivElement>('.dv-stage')!;
  const canvas = ov.querySelector<HTMLDivElement>('.dv-canvas')!;
  const pct = ov.querySelector<HTMLButtonElement>('.dv-pct')!;

  const svg = source.cloneNode(true) as SVGSVGElement | HTMLImageElement;
  const [vw, vh] = source instanceof HTMLImageElement
    ? [source.naturalWidth, source.naturalHeight]
    : [source.viewBox.baseVal?.width, source.viewBox.baseVal?.height];
  const natW = vw || source.getBoundingClientRect().width;
  const natH = vh || source.getBoundingClientRect().height;
  svg.removeAttribute('style');
  svg.setAttribute('width', String(natW));
  svg.setAttribute('height', String(natH));
  canvas.replaceChildren(svg);

  let scale = 1, x = 0, y = 0;
  const apply = () => {
    canvas.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    pct.textContent = `${Math.round(scale * 100)}%`;
  };
  const fit = () => {
    const r = stage.getBoundingClientRect();
    scale = Math.min((r.width * 0.92) / natW, (r.height * 0.88) / natH, 3);
    x = (r.width - natW * scale) / 2;
    y = (r.height - natH * scale) / 2;
    apply();
  };
  // zoom keeping the point (cx, cy) in stage coordinates fixed
  const zoomAt = (factor: number, cx: number, cy: number) => {
    const next = Math.min(MAX, Math.max(MIN, scale * factor));
    const k = next / scale;
    x = cx - (cx - x) * k;
    y = cy - (cy - y) * k;
    scale = next;
    apply();
  };
  const centre = () => {
    const r = stage.getBoundingClientRect();
    return [r.width / 2, r.height / 2] as const;
  };
  const local = (e: { clientX: number; clientY: number }) => {
    const r = stage.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top] as const;
  };

  const ac = new AbortController();
  const on = <K extends keyof HTMLElementEventMap>(t: EventTarget, type: K | string, fn: (e: any) => void, opts: AddEventListenerOptions = {}) =>
    t.addEventListener(type, fn, { ...opts, signal: ac.signal });

  const close = () => {
    ac.abort();
    ov.classList.remove('dv-open');
    document.documentElement.style.overflow = '';
    canvas.replaceChildren();
    trigger?.focus();
  };

  on(stage, 'wheel', (e: WheelEvent) => {
    e.preventDefault();
    const [cx, cy] = local(e);
    zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0025)), cx, cy);
  }, { passive: false });

  // pointer pan + two-finger pinch
  const pts = new Map<number, { x: number; y: number }>();
  let pinchDist = 0;
  on(stage, 'pointerdown', (e: PointerEvent) => {
    stage.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    stage.classList.add('dv-grabbing');
    if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
    }
  });
  on(stage, 'pointermove', (e: PointerEvent) => {
    const prev = pts.get(e.pointerId);
    if (!prev) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) {
      x += e.clientX - prev.x;
      y += e.clientY - prev.y;
      apply();
    } else if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const [cx, cy] = local({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 });
      if (pinchDist) zoomAt(d / pinchDist, cx, cy);
      pinchDist = d;
    }
  });
  const up = (e: PointerEvent) => {
    pts.delete(e.pointerId);
    if (pts.size < 2) pinchDist = 0;
    if (!pts.size) stage.classList.remove('dv-grabbing');
  };
  on(stage, 'pointerup', up);
  on(stage, 'pointercancel', up);
  on(stage, 'dblclick', (e: MouseEvent) => {
    const [cx, cy] = local(e);
    zoomAt(2, cx, cy);
  });

  on(ov.querySelector('.dv-toolbar')!, 'click', (e: MouseEvent) => {
    const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
    if (act === 'in') zoomAt(1.4, ...centre());
    else if (act === 'out') zoomAt(1 / 1.4, ...centre());
    else if (act === 'fit') fit();
    else if (act === 'close') close();
  });
  on(document, 'keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
    else if (e.key === '+' || e.key === '=') zoomAt(1.4, ...centre());
    else if (e.key === '-' || e.key === '_') zoomAt(1 / 1.4, ...centre());
    else if (e.key === '0') fit();
    else return;
    e.preventDefault();
  });
  on(window, 'resize', fit);

  ov.classList.add('dv-open');
  document.documentElement.style.overflow = 'hidden';
  requestAnimationFrame(fit);
  ov.querySelector<HTMLButtonElement>('[data-act="close"]')!.focus();
}

/** Make a rendered diagram container bigger inline and clickable. */
export function enhanceDiagram(container: HTMLElement) {
  const svg = container.querySelector<SVGSVGElement | HTMLImageElement>('svg, img');
  if (!svg) return;

  // Let it grow past mermaid's natural width (up to 1.4×) when there is room,
  // instead of sitting small in the middle of a wide box.
  if (svg instanceof SVGSVGElement) {
    const natW = svg.viewBox.baseVal?.width || svg.getBoundingClientRect().width;
    svg.style.maxWidth = `${Math.round(natW * 1.4)}px`;
    svg.style.width = '100%';
    svg.style.height = 'auto';
  }

  container.classList.add('dv-zoomable');
  container.tabIndex = 0;
  container.setAttribute('role', 'button');
  container.setAttribute('aria-label', svg instanceof HTMLImageElement && svg.alt ? `${svg.alt}. Open full screen to zoom and pan` : 'Open diagram full screen to zoom and pan');

  const badge = document.createElement('span');
  badge.className = 'dv-badge';
  badge.setAttribute('aria-hidden', 'true');
  badge.innerHTML = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg> Expand`;
  container.appendChild(badge);

  const open = () => openDiagram(svg, container);
  container.addEventListener('click', open);
  container.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      open();
    }
  });
}
