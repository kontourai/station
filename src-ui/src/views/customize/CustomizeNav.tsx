import { NavRow } from '../../components/NavRow';
import { useNavigation } from '../../contexts/NavigationContext';
import { useLocale } from '../../i18n/LocaleContext';
import { CustomizeItemLink } from './CustomizeItemLink';
import { OVERVIEW_GLYPH } from './customize-glyphs';
import { useCustomizeGroups } from './useCustomizeGroups';
import { useCustomizePins } from './useCustomizePins';
import './customize.css';

/**
 * The Customize page's left list: Overview, then each group and its items.
 * Hidden on a phone, where the landing's list is the way in.
 */
export function CustomizeNav({ activeId }: { activeId: string | null }) {
  const locale = useLocale();
  const groups = useCustomizeGroups({ withCounts: true });
  const { isPinned } = useCustomizePins();
  const { navigate } = useNavigation();
  return (
    <nav
      {...locale.textProps}
      className="customize-nav"
      aria-label={locale.ui('Customize')}
    >
      <p
        {...locale.textProps}
        className="customize-nav__title"
        aria-hidden="true"
      >
        {locale.ui('Customize')}
      </p>
      <NavRow
        href="/customize"
        icon={OVERVIEW_GLYPH}
        label={locale.ui('Overview')}
        current={activeId === 'customize'}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
            return;
          event.preventDefault();
          navigate('/customize');
        }}
      />
      {groups.map((group) => (
        <section
          key={group.id}
          className="customize-nav__group"
          aria-labelledby={`customize-nav-${group.id}`}
        >
          <h2
            id={`customize-nav-${group.id}`}
            className="customize-nav__group-label"
          >
            {group.label}
          </h2>
          <ul className="customize-nav__list">
            {group.items.map((item) => (
              <li key={item.id}>
                <CustomizeItemLink
                  item={item}
                  current={item.id === activeId}
                  pinned={isPinned(item.id)}
                />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  );
}
