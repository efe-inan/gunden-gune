import { ICON_SVGS } from './icons/svgMap.js';

let maskCounter = 0;

function renderIcon(name, { size = 18, className = '' } = {}) {
  let svg = ICON_SVGS[name];
  if (!svg) {
    throw new Error(`Unknown icon: ${name}`);
  }

  if (svg.includes('<mask id="')) {
    maskCounter += 1;
    const suffix = `-${maskCounter}`;
    svg = svg.replace(/<mask id="([^"]+)"/g, (_, id) => `<mask id="${id}${suffix}"`);
    svg = svg.replace(/url\(#([^)]+)\)/g, (_, id) => `url(#${id}${suffix})`);
  }

  const classAttr = className ? ` class="${className}"` : '';
  return svg.replace(
    'width="24" height="24"',
    `width="${size}" height="${size}"${classAttr} aria-hidden="true"`
  );
}

export const BrandMark = ({ className = 'brand-mark-svg', size = 20 } = {}) =>
  renderIcon('brand-mark', { className, size });

export const LeafIcon = ({ className = '', size = 18 } = {}) =>
  renderIcon('leaf', { className, size });

export const StageIcons = {
  tohum: ({ size = 18 } = {}) => renderIcon('seed', { size }),
  filiz: ({ size = 18 } = {}) => renderIcon('sprout', { size }),
  govde: ({ size = 18 } = {}) => renderIcon('stem', { size }),
  yaprak: ({ size = 18 } = {}) => LeafIcon({ size }),
};

export const SunIcon = ({ className = '', size = 16 } = {}) =>
  renderIcon('sun', { className, size });

export const MoonIcon = ({ className = '', size = 16 } = {}) =>
  renderIcon('moon', { className, size });

export const SystemIcon = ({ className = '', size = 16 } = {}) =>
  renderIcon('monitor', { className, size });

export const ArrowRightIcon = ({ className = '', size = 16 } = {}) =>
  renderIcon('arrow-right', { className, size });

export const ArrowLeftIcon = ({ className = '', size = 16 } = {}) =>
  renderIcon('arrow-left', { className, size });

export const CheckIcon = ({ className = '', size = 16 } = {}) =>
  renderIcon('check', { className, size });

export const ClockIcon = ({ className = '', size = 16 } = {}) =>
  renderIcon('clock', { className, size });

export const PenIcon = ({ className = '', size = 16 } = {}) =>
  renderIcon('pen', { className, size });

export const DifficultyLeaves = ({ level = 1, max = 5 } = {}) => {
  let leavesHtml = '';
  for (let i = 1; i <= max; i++) {
    const isFilled = i <= level;
    leavesHtml += `
      <span class="difficulty-leaf ${isFilled ? 'is-active' : 'is-muted'}" aria-hidden="true">
        ${renderIcon(isFilled ? 'leaf-filled' : 'leaf', { size: 14 })}
      </span>
    `;
  }
  return `<span class="difficulty-leaves-wrapper" role="img" aria-label="Zorluk düzeyi ${level} / ${max}" title="Zorluk: ${level} / ${max}">${leavesHtml}</span>`;
};

export const DomainIcons = {
  wallet: ({ size = 18 } = {}) => renderIcon('wallet', { size }),
  focus: ({ size = 18 } = {}) => renderIcon('target', { size }),
  lotus: ({ size = 18 } = {}) => renderIcon('lotus', { size }),
  users: ({ size = 18 } = {}) => renderIcon('users', { size }),
  feather: ({ size = 18 } = {}) => renderIcon('feather', { size }),
  zap: ({ size = 18 } = {}) => renderIcon('spark', { size }),
  shield: ({ size = 18 } = {}) => renderIcon('shield-check', { size }),
  moon: ({ size = 18 } = {}) => renderIcon('moon', { size }),
};

export const BadgeIcons = {
  sprout: ({ size = 18 } = {}) => renderIcon('sprout', { size }),
  flame: ({ size = 18 } = {}) => renderIcon('flame', { size }),
  calendar: ({ size = 18 } = {}) => renderIcon('calendar-check', { size }),
  shield: ({ size = 18 } = {}) => renderIcon('shield-check', { size }),
  mountain: ({ size = 18 } = {}) => renderIcon('mountain', { size }),
  award: ({ size = 18 } = {}) => renderIcon('award', { size }),
};
