// Mount a page's React tree once. During development, Vite re-runs an entry
// file when it changes; reusing the existing root avoids creating a second one.
import { createRoot } from 'react-dom/client';

export function mount(element, id = 'root') {
  const container = document.getElementById(id);
  const root = container.__rhemaRoot || (container.__rhemaRoot = createRoot(container));
  root.render(element);
}
