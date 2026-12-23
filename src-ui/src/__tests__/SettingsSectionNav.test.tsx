/** @vitest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { SectionNav } from '../components/SectionNav';
import { settingsSectionNavItems } from '../views/SettingsView';

test('Settings offers topic links that stay within Settings', () => {
  render(
    <SectionNav
      aria-label="Settings sections"
      items={settingsSectionNavItems((section) => `/settings?view=${section}`)}
      activeKey="permissions"
      onNavigate={() => {}}
    />,
  );
  expect(screen.getAllByRole('navigation')).toHaveLength(1);
  expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual([
    'General',
    'Permissions and safety',
    'Appearance',
    'Chat',
    'Voice',
    'Notifications',
    'Keyboard shortcuts',
    'Devices',
    'Privacy & sharing',
    'Your knowledge',
    'Advanced',
    'About',
  ]);
  for (const link of screen.getAllByRole('link')) {
    expect(link.getAttribute('href')).toMatch(/^\/settings\?view=/);
  }
  const permissions = screen.getByRole('link', {
    name: 'Permissions and safety',
  });
  expect(permissions.getAttribute('href')).toBe('/settings?view=permissions');
  expect(permissions.getAttribute('aria-current')).toBe('location');
});
