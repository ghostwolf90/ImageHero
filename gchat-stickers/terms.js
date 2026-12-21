'use strict';

const article = document.querySelector('#terms');
const check = document.querySelector('#agree-check');
const acceptButton = document.querySelector('#accept');
const form = document.querySelector('#consent-form');
const status = document.querySelector('#consent-status');
const acceptedView = document.querySelector('#accepted-view');
const acceptedStatus = document.querySelector('#accepted-status');
const nextTelegram = new URLSearchParams(location.search).get('next') === 'telegram';
let reachedEnd = false;

document.querySelector('#terms-version').textContent = GcsTerms.version;

function checkReadProgress() {
  if (reachedEnd || article.scrollHeight - article.scrollTop - article.clientHeight > 4) return;
  reachedEnd = true;
  document.querySelector('#read-hint').textContent = GcsI18n.t('terms_read_end');
  check.disabled = false;
  updateButton();
}

function updateButton() {
  acceptButton.disabled = !(reachedEnd && check.checked);
}

function continueOrClose() {
  if (nextTelegram) location.replace(chrome.runtime.getURL('telegram.html'));
  else window.close();
}

function showAccepted(message) {
  form.hidden = true;
  acceptedView.hidden = false;
  acceptedStatus.textContent = message;
  document.querySelector('#continue').textContent = nextTelegram ? GcsI18n.t('continue_tg') : GcsI18n.t('close_terms');
}

article.addEventListener('scroll', checkReadProgress, { passive: true });
window.addEventListener('resize', checkReadProgress);
check.addEventListener('change', updateButton);
document.querySelector('#continue').addEventListener('click', continueOrClose);

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!reachedEnd || !check.checked) return;
  acceptButton.disabled = true;
  try {
    await GcsTerms.accept();
    showAccepted(GcsI18n.t('accepted'));
    if (nextTelegram) continueOrClose();
  } catch (error) {
    status.hidden = false;
    status.textContent = GcsI18n.t('consent_save_failed');
    updateButton();
  }
});

document.querySelector('#decline').addEventListener('click', () => {
  check.checked = false;
  acceptButton.disabled = true;
  status.hidden = false;
  status.textContent = GcsI18n.t('consent_declined');
});

GcsTerms.hasConsent().then(accepted => {
  if (accepted) {
    showAccepted(GcsI18n.t('consent_already'));
  } else {
    checkReadProgress();
  }
});
