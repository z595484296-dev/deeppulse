/* Keep the previous layout, but never expose an obsolete reading as current. */
export function setChanPending(container, pending) {
  const body = container.querySelector('#mk-chan-body');
  const active = body.ownerDocument?.activeElement;
  if (pending && active && body.contains(active)) {
    container.querySelector('#mk-chan-engine').focus();
  }
  body.style.visibility = pending ? 'hidden' : '';
  body.inert = pending;
  body.setAttribute('aria-busy', String(pending));
  body.setAttribute('aria-hidden', String(pending));
  container.querySelector('#mk-chan-pending').hidden = !pending;
}
