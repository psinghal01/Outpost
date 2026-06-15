import { useEffect } from 'react';
import { Dashboard } from './components/Dashboard';
import { Landing } from './components/landing';
import OutpostLanding from './components/landingmain';
import { BrowserRouter, Routes, Route, useLocation } from 'react-router-dom';

function ScrollToHash() {
  const { pathname, hash } = useLocation();

  useEffect(() => {
    if (!hash) return;
    const id = hash.slice(1);
    const target = document.getElementById(id);
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'smooth' });
    }
  }, [pathname, hash]);

  return null;
}

function App() {
  return (
    <BrowserRouter>
      <ScrollToHash />
      <Routes>
        <Route path="/" element={<OutpostLanding />} />
        <Route path="/deploy" element={<Landing />} />
        <Route path="/dashboard" element={<Dashboard />} />
        <Route path="*" element={<OutpostLanding />} />
      </Routes>
    </BrowserRouter>
  );
}

export default App;
