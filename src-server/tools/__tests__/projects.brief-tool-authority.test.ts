import { expect, test } from 'vitest';
import {
  authorizeStationControlRequest,
  matchStationControlRoute,
  type StationControlPolicyCaller,
} from '../station-control-policy.js';

const operator = 'human:fixture:operator';
const isOperatorPrincipal = (id: string) => id === operator;
const callers: (StationControlPolicyCaller | null)[] = [
  null,
  { assurance: 'bound', principal: { id: operator, elevationEligible: true } },
  { assurance: 'bound', principal: { id: operator, elevationEligible: false } },
  {
    assurance: 'bound',
    principal: { id: 'human:fixture:member', elevationEligible: true },
  },
  {
    assurance: 'delegated-custody',
    principal: { id: operator, elevationEligible: true },
  },
  {
    assurance: 'bearer-exposed',
    principal: { id: operator, elevationEligible: true },
  },
];

test.each([
  ['PUT', '/api/projects/acme'],
  ['POST', '/api/projects'],
  ['POST', '/api/projects/acme/knowledge/ns/rules/upload'],
  ['PUT', '/api/projects/acme/knowledge/ns/rules/d1'],
  ['POST', '/api/projects/acme/knowledge/ns/rules/scan'],
  ['DELETE', '/api/projects/acme/knowledge/ns/rules/d1'],
  ['PUT', '/api/projects/acme/library/uploads'],
  ['DELETE', '/api/projects/acme/library/uploads'],
  ['POST', '/api/setup-bundles/import'],
])('no tool reaches a Project write: %s %s', (method, route) => {
  expect(matchStationControlRoute(method, route)).toBeUndefined();
  for (const caller of callers)
    expect(
      authorizeStationControlRequest(method, route, {
        caller,
        isOperatorPrincipal,
      })?.code,
    ).toBe('station_control_route_unmapped');
});
