import React from 'react';
import type { UserProfile } from '../../types';
import { Gamepad2, MessagesSquare, Settings, User } from 'lucide-react';
import { ExpressionMenu } from './ExpressionMenu';
import { ErrorBoundary } from './ErrorBoundary';
import { Tooltip } from './Tooltip';

interface HeaderProps {
  onOpenSettings: () => void;
  onOpenProfile: () => void;
  userProfile: UserProfile | null;
  currentEmotion: string;
  onSelectEmotion: (emotion: string) => void;
  onOpenHistory: () => void;
  onOpenMinigames: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  onOpenSettings,
  onOpenProfile,
  userProfile,
  currentEmotion,
  onSelectEmotion,
  onOpenHistory,
  onOpenMinigames
}) => {
  return (
    <header className="header-container floating-header">
      {/* Left: App Brand (Pom-Pom Logo + VIERA) */}
      <div className="header-left">
        <div className="brand-badge">
          <img src="/viera-avatar.png" alt="Viera Logo" className="brand-logo-img" />
          <span className="brand-title">VIERA</span>
        </div>
      </div>

      {/* Right: Settings & Profile (⚙ ◉) */}
      <div className="header-right">
        <Tooltip label="Minigames" placement="bottom">
          <button
            type="button"
            className="icon-btn"
            onClick={onOpenMinigames}
            aria-label="Open Minigames"
          >
            <Gamepad2 size={23} strokeWidth={2} />
          </button>
        </Tooltip>

        <ErrorBoundary>
          <ExpressionMenu
            currentEmotion={currentEmotion}
            onSelectEmotion={onSelectEmotion}
          />
        </ErrorBoundary>

        <Tooltip label="Conversation History" placement="bottom">
          <button
            type="button"
            className="icon-btn"
            onClick={onOpenHistory}
            aria-label="Open Conversation History"
          >
            <MessagesSquare size={23} strokeWidth={2} />
          </button>
        </Tooltip>

        {/* Settings Icon */}
        <Tooltip label="Settings & API" placement="bottom">
          <button 
            className="icon-btn settings-btn" 
            onClick={onOpenSettings} 
            aria-label="Open Settings and API Configuration"
          >
            <Settings size={23} strokeWidth={2} />
          </button>
        </Tooltip>

        {/* User Profile Avatar Icon */}
        <Tooltip label="Profile & Account" placement="bottom">
          <button 
            className="icon-btn profile-avatar-btn" 
            onClick={onOpenProfile} 
            aria-label="Open Profile and Account"
          >
            {userProfile?.picture ? (
              <img src={userProfile.picture} alt={userProfile.nickname || 'Profile'} className="header-user-avatar" />
            ) : (
              <User size={27} strokeWidth={2} />
            )}
          </button>
        </Tooltip>
      </div>
    </header>
  );
};
