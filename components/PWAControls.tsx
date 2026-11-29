import React, { useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function usePWAInstall() {
    const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
    const [isInstalled, setIsInstalled] = useState(false);
    const [isIOS, setIsIOS] = useState(false);

    useEffect(() => {
        const isStandalone =
            window.matchMedia('(display-mode: standalone)').matches ||
            (window.navigator as unknown as { standalone?: boolean }).standalone === true;
        setIsInstalled(isStandalone);

        const userAgent = window.navigator.userAgent.toLowerCase();
        setIsIOS(/iphone|ipad|ipod/.test(userAgent));

        const handleBeforeInstallPrompt = (e: Event) => {
            e.preventDefault();
            setDeferredPrompt(e as BeforeInstallPromptEvent);
        };

        const handleAppInstalled = () => {
            setIsInstalled(true);
            setDeferredPrompt(null);
        };

        window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
        window.addEventListener('appinstalled', handleAppInstalled);

        return () => {
            window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
            window.removeEventListener('appinstalled', handleAppInstalled);
        };
    }, []);

    const install = async () => {
        if (!deferredPrompt) return false;
        await deferredPrompt.prompt();
        const { outcome } = await deferredPrompt.userChoice;
        if (outcome === 'accepted') {
            setIsInstalled(true);
            setDeferredPrompt(null);
            return true;
        }
        return false;
    };

    return {
        isInstallable: !!deferredPrompt,
        isInstalled,
        isIOS,
        install,
    };
}

export function useOnlineStatus() {
    const [isOnline, setIsOnline] = useState(
        typeof navigator !== 'undefined' ? navigator.onLine : true
    );

    useEffect(() => {
        const handleOnline = () => setIsOnline(true);
        const handleOffline = () => setIsOnline(false);

        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);

        return () => {
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
        };
    }, []);

    return isOnline;
}

export const PWAInstallButton: React.FC = () => {
    const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
    const [showIOSGuide, setShowIOSGuide] = useState(false);

    if (isInstalled) {
        return null;
    }

    if (isInstallable) {
        return (
            <button
                type="button"
                onClick={install}
                className="flex items-center gap-1.5 rounded-xl border border-cyan-500/40 bg-cyan-600/20 px-3 py-2 text-[10px] font-black uppercase tracking-wider text-cyan-200 shadow-xl transition-all hover:bg-cyan-600 hover:text-white"
                title="Install Solar Scope Radio for offline use"
            >
                <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                </svg>
                Install App
            </button>
        );
    }

    if (isIOS) {
        return (
            <>
                <button
                    type="button"
                    onClick={() => setShowIOSGuide(true)}
                    className="flex items-center gap-1.5 rounded-xl border border-cyan-500/40 bg-slate-950/92 px-3 py-2 text-[10px] font-black uppercase tracking-wider text-cyan-200 shadow-xl transition-all hover:bg-cyan-600/30 hover:text-white"
                    title="Install on iOS"
                >
                    Install App
                </button>

                {showIOSGuide && (
                    <div className="fixed inset-0 z-[95] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
                        <div className="w-full max-w-sm rounded-2xl border border-white/15 bg-slate-950 p-6 text-slate-200 shadow-2xl">
                            <h3 className="text-base font-black uppercase tracking-wide text-white">
                                Install on iPhone / iPad
                            </h3>
                            <p className="mt-2.5 text-xs leading-relaxed text-slate-300">
                                1. Tap the <strong className="text-white">Share</strong> button in the Safari toolbar.
                                <br />
                                2. Scroll down and tap <strong className="text-white">Add to Home Screen</strong>.
                            </p>
                            <button
                                type="button"
                                onClick={() => setShowIOSGuide(false)}
                                className="mt-4 w-full rounded-xl bg-cyan-600 py-2 text-xs font-black uppercase tracking-wider text-white transition hover:bg-cyan-500"
                            >
                                Close
                            </button>
                        </div>
                    </div>
                )}
            </>
        );
    }

    return null;
};

export const OfflineIndicator: React.FC<{ stationCount?: number }> = ({ stationCount }) => {
    const isOnline = useOnlineStatus();

    if (isOnline) return null;

    return (
        <div
            role="status"
            className="pointer-events-none fixed top-20 left-5 z-[70] flex items-center gap-2 rounded-xl border border-amber-400/40 bg-amber-950/90 px-3 py-1.5 text-[11px] font-bold text-amber-200 shadow-xl backdrop-blur-md"
        >
            <span className="h-2 w-2 rounded-full bg-amber-400 animate-pulse" />
            <span>
                Offline Mode — {stationCount && stationCount > 0 ? `${stationCount.toLocaleString()} cached stations` : 'Cached data'} active
            </span>
        </div>
    );
};
