'use strict';

// Shows where the AI just acted: a fading ring at the pointer, and a thin frame
// round the screen while a task runs. The window ignores the mouse entirely.

window.updraft.on('overlay:pointer', ({ x, y, kind }) => {
  const ring = document.createElement('div');
  ring.className = `ring ${kind}`;
  ring.style.left = `${x}px`;
  ring.style.top = `${y}px`;
  document.body.appendChild(ring);
  setTimeout(() => ring.remove(), 1000);
});
