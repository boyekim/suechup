import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { isTauri } from '@tauri-apps/api/core';
import { DesktopApp } from './desktop/DesktopApp';
import './styles.css';

const desktop=isTauri();
if(desktop) document.documentElement.classList.add('desktop-runtime');
createRoot(document.getElementById('root')!).render(<StrictMode>{desktop ? <DesktopApp/> : <App />}</StrictMode>);
