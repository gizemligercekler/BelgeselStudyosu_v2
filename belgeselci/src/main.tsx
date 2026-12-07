import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { StudioErrorBoundary } from './components/StudioErrorBoundary.tsx';
import { initGlobalErrorHandlers } from './utils/clientLogger.ts';
import './index.css';

initGlobalErrorHandlers();

createRoot(document.getElementById('root')!).render(
  <StudioErrorBoundary>
    <App />
  </StudioErrorBoundary>
);
