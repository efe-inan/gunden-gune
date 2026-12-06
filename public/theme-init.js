(function () {
  try {
    var raw = localStorage.getItem('gunden_gune_app_state_v1');
    var theme = 'system';
    if (raw) {
      var parsed = JSON.parse(raw);
      if (parsed && parsed.settings && parsed.settings.theme) {
        theme = parsed.settings.theme;
      }
    }
    var resolved = theme;
    if (theme === 'system' || !theme) {
      resolved =
        window.matchMedia &&
        window.matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light';
    }
    document.documentElement.setAttribute('data-theme', resolved === 'dark' ? 'dark' : 'light');
  } catch (e) {}
})();
