import {actionButton} from './button-motion.js';
import {initFitting} from './fitting.js';
for(const link of document.querySelectorAll('[data-info-motion]')) {
  const animated=actionButton(link.textContent.trim(),link.classList.contains('button--solid'),link.getAttribute('href'));
  link.replaceWith(animated);
}
initFitting();
