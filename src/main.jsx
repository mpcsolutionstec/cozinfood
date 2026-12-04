import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import AuthGate from './components/AuthGate.jsx';
import PublicTableOrder from './components/PublicTableOrder.jsx';
import PublicDigitalMenu from './components/PublicDigitalMenu.jsx';
import './tailwind.css';
import './digital-menu.css';
import './public-pizza-picker.css';
import './product-menu-photos.css';
import './styles.css';
import './auth.css';
import './tables.css';
import './kds.css';
import './pizza.css';
import './pizza-photos.css';
import './inventory.css';
import './salon-service.css';
import './qr-cart.css';
import './confirm-dialog.css';
import './theme.css';
import './pos.css';
import './products.css';
import './quantity-control.css';
import './brand-theme.css';
import './financial.css';
import './financial-history.css';
import './components/delivery.css';
import './components/courier-mobile.css';
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  let refreshingForServiceWorkerUpdate = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshingForServiceWorkerUpdate) return;
    refreshingForServiceWorkerUpdate = true;
    window.location.reload();
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`)
      .then(registration => registration.update().catch(() => {}))
      .catch(() => {});
  }, { once: true });
}
const tableQrToken = new URLSearchParams(window.location.search).get('mesa');
const digitalMenuSlug = new URLSearchParams(window.location.search).get('cardapio');
const app = tableQrToken ? <PublicTableOrder qrToken={tableQrToken}/> : digitalMenuSlug ? <PublicDigitalMenu slug={digitalMenuSlug}/> : <AuthGate><App /></AuthGate>;
createRoot(document.getElementById('root')).render(<React.StrictMode>{app}</React.StrictMode>);
