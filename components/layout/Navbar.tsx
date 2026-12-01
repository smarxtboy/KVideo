import Link from 'next/link';
import { ThemeSwitcher } from '@/components/ThemeSwitcher';
import { Icons } from '@/components/ui/Icon';
import { siteConfig } from '@/lib/config/site-config';

interface NavbarProps {
    onReset: () => void;
    isPremiumMode?: boolean;
}

export function Navbar({ onReset, isPremiumMode = false }: NavbarProps) {
    const settingsHref = isPremiumMode ? '/premium/settings' : '/settings';

    return (
        <nav className="yt-masthead">
            <div className="yt-masthead-inner">
                <div className="yt-left">
                    <button className="yt-icon-btn" aria-label="菜单" type="button">
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M3 6h18v2H3zm0 5h18v2H3zm0 5h18v2H3z" />
                        </svg>
                    </button>
                    <Link href={isPremiumMode ? '/premium' : '/'} className="yt-brand" onClick={onReset}>
                        <span className="yt-logo">K</span>
                        <span className="yt-brand-name">{siteConfig.name}</span>
                    </Link>
                </div>

                <div className="yt-right">
                    <a
                        href="https://github.com/KuekHaoYang/KVideo"
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="GitHub 仓库"
                    >
                        <Icons.Github size={22} />
                    </a>
                    <Link href={settingsHref} aria-label="设置">
                        <svg width="22" height="22" viewBox="0 -960 960 960" fill="currentColor">
                            <path d="m370-80-16-128q-13-5-24.5-12T307-235l-119 50L78-375l103-78q-1-7-1-13.5v-27q0-6.5 1-13.5L78-585l110-190 119 50q11-8 23-15t24-12l16-128h220l16 128q13 5 24.5 12t22.5 15l119-50 110 190-103 78q1 7 1 13.5v27q0 6.5-2 13.5l103 78-110 190-118-50q-11 8-23 15t-24 12L590-80H370Zm70-80h79l14-106q31-8 57.5-23.5T639-327l99 41 39-68-86-65q5-14 7-29.5t2-31.5q0-16-2-31.5t-7-29.5l86-65-39-68-99 42q-22-23-48.5-38.5T533-694l-13-106h-79l-14 106q-31 8-57.5 23.5T321-633l-99-41-39 68 86 64q-5 15-7 30t-2 32q0 16 2 31t7 30l-86 65 39 68 99-42q22 23 48.5 38.5T427-266l13 106Zm42-180q58 0 99-41t41-99q0-58-41-99t-99-41q-59 0-99.5 41T342-480q0 58 40.5 99t99.5 41Zm-2-140Z" />
                        </svg>
                    </Link>
                    <ThemeSwitcher />
                </div>
            </div>
        </nav>
    );
}
