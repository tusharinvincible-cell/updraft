'use strict';

const api = window.updraft;
const text = document.getElementById('text');

api.on('agent:event', ({ type, data }) => {
  if (type === 'status') {
    text.textContent = data;
    document.body.classList.toggle('waiting', /^(Waiting|Paused)/.test(data));
  } else if (type === 'start') {
    text.textContent = 'Starting…';
  }
});

document.getElementById('stop').onclick = () => api.stop();
