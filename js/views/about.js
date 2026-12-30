/**
 * 关于页 —— 品牌、版本、隐私说明、计算口径入口与开源仓库。
 * 原左下角「关于」弹窗抽取为独立路由页面（#/about），入口位于侧栏「设置」下方。
 */
import { icon, brandMark } from '../icons.js';
import { t } from '../i18n.js';
import { escapeHtml } from '../ui.js';
import { APP_VERSION, REPO_URL } from '../defaults.js';

export function renderAbout(ctx) {
  const view = ctx.container;
  const s = ctx.settings;
  const logoHtml = brandMark(88, {
    logo: s.logo,
    logoPreset: s.logoPreset,
    rounded: 24,
  });

  view.innerHTML = `
    <div class="view view-about">
      <section class="card about-card">
        <div class="about-hero">
          <span class="about-mark about-mark-lg">${logoHtml}</span>
          <div class="about-hero-text">
            <div class="about-name about-name-lg">${escapeHtml(t('app.name'))}</div>
            <div class="about-tag">${escapeHtml(t('about.lead'))}</div>
            <div class="about-version">${escapeHtml(t('app.version', { v: APP_VERSION }))}</div>
          </div>
        </div>
        <p class="about-desc">${escapeHtml(t('about.desc'))}</p>
        <div class="about-note">${icon('shieldCheck', 16)}<span>${escapeHtml(t('about.privacy'))}</span></div>
        <div class="about-meta">
          <span class="about-chip">${escapeHtml(t('about.features'))}</span>
          <span class="about-chip">${escapeHtml(t('about.license'))}</span>
        </div>
      </section>

      <section class="card about-card">
        <h2 class="sc-title">${escapeHtml(t('about.moreTitle'))}</h2>
        <p class="sc-sub">${escapeHtml(t('about.moreSub'))}</p>
        <div class="about-actions">
          <button type="button" class="btn btn-soft" data-about-rules>${icon('help', 15)} ${escapeHtml(t('about.rulesBtn'))}</button>
          <a class="btn btn-soft" href="${REPO_URL}" target="_blank" rel="noopener noreferrer">${icon('link', 15)} ${escapeHtml(t('about.repo'))}</a>
        </div>
      </section>
    </div>`;

  view.onclick = (e) => {
    if (e.target.closest('[data-about-rules]')) {
      ctx.openCalcSheet();
    }
  };

  return () => { view.onclick = null; };
}
