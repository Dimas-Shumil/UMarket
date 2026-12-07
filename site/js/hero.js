export function initHero(hero) {
  const slides = [...hero.querySelectorAll('.hero__slide')];
  const controls = hero.querySelector('[data-hero-controls]');
  const dots = [...controls.querySelectorAll('[data-slide]')];
  let active = 0;
  let gesture;

  function show(index, { focusDot = false } = {}) {
    const next = (index + slides.length) % slides.length;
    if (focusDot || (next !== active && slides[active].contains(document.activeElement))) dots[next].focus();
    active = next;
    slides.forEach((slide, i) => {
      slide.classList.toggle('is-active', i === active);
      slide.inert = i !== active;
      if (i === active) dots[i].setAttribute('aria-current', 'true');
      else dots[i].removeAttribute('aria-current');
    });
  }

  dots.forEach((dot, i) => dot.addEventListener('click', () => show(i)));
  controls.addEventListener('keydown', (event) => {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
    if (!event.target.matches('[data-slide]')) return;
    event.preventDefault();
    const index = { ArrowRight: active + 1, ArrowLeft: active - 1, Home: 0, End: slides.length - 1 };
    show(index[event.key], { focusDot: true });
  });

  hero.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !event.isPrimary || event.target.closest('button, a')) return;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY };
    if (event.pointerType === 'mouse') {
      event.preventDefault();
      hero.setPointerCapture(event.pointerId);
      hero.classList.add('is-dragging');
    }
  });
  function endGesture() {
    gesture = undefined;
    hero.classList.remove('is-dragging');
  }
  hero.addEventListener('pointercancel', endGesture);
  hero.addEventListener('lostpointercapture', endGesture);
  hero.addEventListener('pointerup', (event) => {
    if (gesture?.id !== event.pointerId) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    endGesture();
    if (Math.abs(dx) >= 55 && Math.abs(dx) > Math.abs(dy) * 1.3) show(active + (dx < 0 ? 1 : -1));
  });

  initShowcase(hero.querySelector('[data-showcase]'));
  controls.hidden = false;
}

function initShowcase(showcase) {
  const items = [...showcase.querySelectorAll('[data-jewel]')];
  const caption = showcase.querySelector('[data-jewel-caption]');
  let hovered, focused, selected;
  const available = new Set();
  fetch('/api/catalog?collection=exclusive').then(r=>r.ok?r.json():null).then(data=>{for(const p of data?.products ?? []) if(p.collections.includes('exclusive')) available.add(p.slug);}).catch(()=>{});

  function render() {
    const current = hovered ?? focused ?? selected;
    items.forEach((item) => {
      item.classList.toggle('is-highlighted', item === current);
      item.setAttribute('aria-pressed', String(item === selected));
    });
    caption.textContent = current?.getAttribute('aria-label') ?? '';
  }

  items.forEach((item) => {
    item.addEventListener('pointerenter', (event) => {
      if (event.pointerType === 'mouse') {
        hovered = item;
        render();
      }
    });
    item.addEventListener('pointerleave', () => {
      hovered = undefined;
      render();
    });
    item.addEventListener('focus', () => {
      if (item.matches(':focus-visible')) focused = item;
      render();
    });
    item.addEventListener('blur', () => {
      focused = undefined;
      render();
    });
    item.addEventListener('click', () => {
      const touch = matchMedia('(hover: none)').matches;
      if (available.has(item.dataset.jewel) && (!touch || selected === item)) { location.assign('/product/'+encodeURIComponent(item.dataset.jewel)+'?from=%2Fexclusive'); return; }
      selected = selected === item ? undefined : item;
      render();
    });
  });
  showcase.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    hovered = focused = selected = undefined;
    render();
  });
}
