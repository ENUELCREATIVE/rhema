// Connects the phone's back button / gesture and the browser's Back button to
// RHEMA's own layers (sheets, pages, tabs), which live in component state
// rather than in the URL.
//
// The app reports how many layers are open (`sync(depth)`). While anything is
// open we keep exactly one extra history entry; pressing Back pops it, we ask
// the app to close its top layer (`onBack`), and re-add the entry if layers are
// still open. With nothing open, Back leaves the app as normal.
export function createNav() {
  let onBack = null;
  let guard = false; // our extra history entry is in place
  let ignoreNextPop = false; // the pop we caused ourselves

  const handlePop = () => {
    if (ignoreNextPop) {
      ignoreNextPop = false;
      return;
    }
    guard = false;
    if (onBack) onBack();
  };

  return {
    attach(fn) {
      onBack = fn;
      window.addEventListener('popstate', handlePop);
    },
    detach() {
      onBack = null;
      window.removeEventListener('popstate', handlePop);
    },
    sync(depth) {
      if (depth > 0 && !guard) {
        history.pushState({ rhema: 'layer' }, '');
        guard = true;
      } else if (depth === 0 && guard) {
        // Closed with an on-screen button: remove our entry so the next Back leaves.
        guard = false;
        ignoreNextPop = true;
        history.back();
      }
    },
  };
}
