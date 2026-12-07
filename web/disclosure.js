const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

export function animateDisclosure(details) {
  const summary = details.querySelector(':scope > summary');
  const content = details.querySelector(':scope > .disclosure-content');
  let animation;
  let expanded = details.open;

  summary.addEventListener('click', event => {
    if (reducedMotion.matches || !content.animate) return;
    event.preventDefault();
    if (!animation) expanded = details.open;
    const from = details.open ? content.getBoundingClientRect().height : 0;
    const opacity = details.open ? Number(getComputedStyle(content).opacity) : 0;
    expanded = !expanded;
    animation?.cancel();
    details.open = true;
    if (!expanded && content.contains(document.activeElement)) summary.focus({ preventScroll: true });
    content.inert = !expanded;
    summary.setAttribute('aria-expanded', String(expanded));
    details.classList.toggle('is-collapsing', !expanded);
    content.classList.add('is-sliding');
    const to = expanded ? content.getBoundingClientRect().height : 0;
    const current = content.animate([{ height: from + 'px', opacity }, { height: to + 'px', opacity: expanded ? 1 : 0 }], {
      duration: expanded ? 280 : 230,
      easing: 'cubic-bezier(.22, 1, .36, 1)'
    });
    animation = current;
    current.onfinish = () => {
      if (animation !== current) return;
      details.open = expanded;
      content.inert = false;
      content.classList.remove('is-sliding');
      details.classList.remove('is-collapsing');
      summary.removeAttribute('aria-expanded');
      animation = null;
    };
  });
}
