import React, { useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { doc, getDocFromServer } from 'firebase/firestore';
import { Loader2 } from 'lucide-react';
import { apiFetch } from './api';
import { auth, db, handleFirestoreError, logoutUser, OperationType, signInWithGooglePopup } from './firebase';
import AdminPortal from './components/AdminPortal';
import ExamRoom from './components/ExamRoom';
import LandingView from './components/LandingView';
import StudentPortal from './components/StudentPortal';

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState(null);
  const [userProfile, setUserProfile] = useState(null);
  const [adminPreviewStudent, setAdminPreviewStudent] = useState(false);

  const [samplePreviewSession, setSamplePreviewSession] = useState(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState('');
  const [needsStandaloneLink, setNeedsStandaloneLink] = useState(false);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      if (!user) {
        setUserProfile(null);
        setAdminPreviewStudent(false);
        setAuthReady(true);
        return;
      }

      try {
        const res = await apiFetch('/api/auth/sync', { method: 'POST' });
        setUserProfile(res.user);
        setSamplePreviewSession(null);

        try {
          await getDocFromServer(doc(db, 'users', user.uid));
        } catch (fsErr) {
          const msg = String(fsErr?.message || '');
          if (msg.includes('the client is offline')) {
            console.warn('Firestore client offline warning:', msg);
          } else if (msg.toLowerCase().includes('permission')) {
            handleFirestoreError(fsErr, OperationType.GET, `users/${user.uid}`);
          }
        }
      } catch (err) {
        setAuthError(err.message || 'Gagal menyinkronkan profil akun.');
      } finally {
        setAuthReady(true);
      }
    });
    return () => unsub();
  }, []);

  const handleOpenSamplePreview = async () => {
    setLoadingPreview(true);
    setAuthError('');
    try {
      const res = await fetch('/api/public/sample-exam');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal memuat contoh soal.');
      setSamplePreviewSession(data);
    } catch (err) {
      setAuthError(err.message || 'Gagal memuat contoh soal.');
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleSignIn = async () => {
    setSigningIn(true);
    setAuthError('');
    setNeedsStandaloneLink(false);
    try {
      await signInWithGooglePopup();
    } catch (err) {
      const code = err?.code || '';
      if (
        [
          'auth/popup-blocked',
          'auth/popup-closed-by-user',
          'auth/cancelled-popup-request',
          'auth/unauthorized-domain',
        ].includes(code)
      ) {
        setNeedsStandaloneLink(true);
      }
      setAuthError(
        code === 'auth/popup-blocked'
          ? 'Popup login diblokir browser. Izinkan popup atau buka aplikasi di tab baru.'
          : code === 'auth/unauthorized-domain'
          ? 'Domain sedang diotorisasi. Tunggu beberapa saat lalu muat ulang halaman.'
          : err?.message || 'Gagal masuk dengan Google.'
      );
    } finally {
      setSigningIn(false);
    }
  };

  const handleLogout = async () => {
    await logoutUser();
    setUserProfile(null);
    setAdminPreviewStudent(false);
    setSamplePreviewSession(null);
  };

  if (!authReady || (firebaseUser && !userProfile && !authError)) {
    return (
      <div className="min-h-screen bg-[#FAF8F3] flex items-center justify-center">
        <div className="text-center space-y-3">
          <Loader2 className="w-8 h-8 animate-spin text-[#9F2D3A] mx-auto" />
          <p className="text-sm font-semibold text-slate-600">Memuat ExamHub...</p>
        </div>
      </div>
    );
  }

  if (!firebaseUser || !userProfile) {
    if (samplePreviewSession) {
      return (
        <ExamRoom
          session={samplePreviewSession}
          userUid="preview"
          previewMode={true}
          onRequestSignIn={handleSignIn}
          onFinished={() => setSamplePreviewSession(null)}
          onExit={() => setSamplePreviewSession(null)}
        />
      );
    }
    return (
      <LandingView
        onSignIn={handleSignIn}
        onOpenSamplePreview={handleOpenSamplePreview}
        loadingPreview={loadingPreview}
        signingIn={signingIn}
        authError={authError}
        needsStandaloneLink={needsStandaloneLink}
      />
    );
  }

  if (userProfile.role === 'admin' && !adminPreviewStudent) {
    return (
      <AdminPortal
        userProfile={userProfile}
        onLogout={handleLogout}
        onSwitchToStudentPreview={() => setAdminPreviewStudent(true)}
      />
    );
  }

  return (
    <StudentPortal
      userProfile={userProfile}
      onProfileUpdated={(next) => setUserProfile(next)}
      onLogout={handleLogout}
      isAdminPreview={userProfile.role === 'admin'}
      onBackToAdmin={() => setAdminPreviewStudent(false)}
    />
  );
}
