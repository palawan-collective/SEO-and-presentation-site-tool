import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {lazy,Suspense} from 'react';
const Backoffice=lazy(()=>import('./BackofficeApp.tsx'));
import './index.css';

createRoot(document.getElementById('root')!).render(location.pathname.startsWith('/backoffice')?<Suspense fallback={<p>Loading workstation…</p>}><Backoffice /></Suspense>:<App />);
