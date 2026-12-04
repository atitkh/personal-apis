// Runs before the first paint (a classic script file, since the CSP allows no inline script) so the saved
// color scheme is there from the start. Mantine owns the setting after that (same storage key, default dark).
(function () {
  var pref = 'dark';
  try { pref = localStorage.getItem('mantine-color-scheme-value') || 'dark'; } catch (e) { /* storage blocked */ }
  var dark = pref === 'dark' || (pref === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-mantine-color-scheme', dark ? 'dark' : 'light');
}());
