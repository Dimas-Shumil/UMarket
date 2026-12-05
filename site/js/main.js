const status = document.querySelector('#status');
if (status) {
  fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(6000) })
    .then(async (response) => {
      const data = await response.json();
      status.textContent = response.ok && data.database === 'ok'
        ? 'Сервер и PostgreSQL доступны.' : 'PostgreSQL недоступна.';
    })
    .catch(() => { status.textContent = 'Не удалось проверить состояние сервера.'; });
}
