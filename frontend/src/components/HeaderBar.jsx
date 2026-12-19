import React from 'react';
import {
  Activity,
  FileText,
  LayoutDashboard,
  MessageSquare,
  Search,
  Settings,
} from 'lucide-react';

const NAV_TABS = [
  { id: 'telemetry', label: 'Telemetry', icon: Activity },
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'documents', label: 'Documents', icon: FileText },
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'search', label: 'Search', icon: Search },
  { id: 'settings', label: 'Settings', icon: Settings },
];

function resolveServiceStatuses(health, healthError) {
  if (!health || healthError) {
    return [
      {
        id: 'express',
        label: 'Express',
        status: 'down',
        title: healthError
          ? `Express Gateway unreachable: ${healthError}`
          : 'Express Gateway unreachable',
      },
      {
        id: 'aiService',
        label: 'AI Service',
        status: 'down',
        title: 'AI Service unreachable (gateway down)',
      },
      {
        id: 'mongodb',
        label: 'MongoDB',
        status: 'down',
        title: 'MongoDB unreachable (gateway down)',
      },
    ];
  }

  const expressInfo = health.services?.express;
  const aiInfo = health.services?.aiService;
  const mongoInfo = health.services?.mongodb;

  const expressStatus =
    expressInfo?.status === 'ok' ? 'ok' : expressInfo ? 'warn' : 'down';

  let aiStatus = 'down';
  if (aiInfo?.reachable) {
    aiStatus =
      aiInfo.modelLoaded === false || aiInfo.status === 'loading'
        ? 'warn'
        : 'ok';
  }

  let mongoStatus = 'down';
  if (mongoInfo?.connected === true) {
    mongoStatus = 'ok';
  } else if (mongoInfo?.state === 2) {
    mongoStatus = 'warn';
  }

  return [
    {
      id: 'express',
      label: 'Express',
      status: expressStatus,
      title:
        expressInfo?.uptimeSec != null
          ? `Express Gateway: ${expressStatus} (uptime ${Math.round(expressInfo.uptimeSec)}s)`
          : `Express Gateway: ${expressStatus}`,
    },
    {
      id: 'aiService',
      label: 'AI Service',
      status: aiStatus,
      title: aiInfo?.error
        ? `AI Service: ${aiStatus} (${aiInfo.error})`
        : aiInfo?.stage2
          ? `AI Service: ${aiStatus} (${aiInfo.stage2})`
          : `AI Service: ${aiStatus}`,
    },
    {
      id: 'mongodb',
      label: 'MongoDB',
      status: mongoStatus,
      title: mongoInfo?.dbName
        ? `MongoDB (${mongoInfo.dbName}): ${mongoStatus}`
        : `MongoDB: ${mongoStatus}`,
    },
  ];
}

export function HeaderBar({
  currentTab,
  activeTab,
  onSelectTab,
  onTabChange,
  setCurrentTab,
  isStreaming = false,
  documentCount = 0,
  health = null,
  healthError = null,
}) {
  const resolvedTab = currentTab ?? activeTab ?? 'telemetry';
  const handleTabSelect = onSelectTab || onTabChange || setCurrentTab;
  const servicePills = resolveServiceStatuses(health, healthError);

  return (
    <header className="header-bar">
      <div className="header-inner">
        <div className="header-brand">
          <div className="header-logo-mark" aria-hidden="true">
            <Activity size={18} />
          </div>
          <div className="header-title-group">
            <div className="header-title">
              <span>SmartXWeb</span>
              <span className="header-badge">WS 200ms · MERN+RAG</span>
            </div>
          </div>
        </div>

        <nav className="header-nav" aria-label="Primary navigation">
          {NAV_TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = resolvedTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                className={`nav-tab ${isActive ? 'active' : ''}`}
                onClick={() => handleTabSelect?.(tab.id)}
                aria-current={isActive ? 'page' : undefined}
              >
                <Icon size={15} aria-hidden="true" />
                <span>{tab.label}</span>
                {tab.id === 'telemetry' && isStreaming && (
                  <span className="live-pill">
                    <span className="pulse-dot" aria-hidden="true" />
                    LIVE
                  </span>
                )}
                {tab.id === 'documents' && documentCount > 0 && (
                  <span className="nav-badge">{documentCount}</span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="header-health" aria-label="Live service health">
          {servicePills.map((svc) => (
            <div key={svc.id} className="health-pill" title={svc.title}>
              <span
                className={`health-dot ${svc.status}`}
                aria-hidden="true"
              />
              <span>{svc.label}</span>
            </div>
          ))}
        </div>
      </div>
    </header>
  );
}

export default HeaderBar;
