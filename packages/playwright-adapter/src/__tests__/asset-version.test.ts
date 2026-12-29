import { describe, expect, it } from 'vitest';

import { isVersion } from '../crawler/service.js';

describe('version of a script or style file', () => {
  it.each(['?1.3.8.9', '?v=1.3.8', '?ver=20261228', '?_=1798500079', '?hash=a1b2c3', '?t=9'])('%s is one', search => { expect(isVersion(search)).toBe(true); });
  it.each(['', '?', '?v=', '?v=nueva', '?delete', '?delete=1', '?accion=borrar', '?id=7', '?borrar-7', '?v=1&_method=delete', '?v=1;x', '?v=%31', '?v=1/2'])('%s is not', search => { expect(isVersion(search)).toBe(false); });
});
