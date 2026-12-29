// @qap/shared - Module entry point
// 
// This package contains only:
// - Types (TypeScript interfaces and types derived from JSON schemas)
// - Schemas (JSON Schema definitions for validation)
// - Domain (vNext Domain model and knowledge contracts - VNEXT-001)
// - Constants (shared constant values)
// - Utilities (pure functions with no side effects)
//
// NO business logic or imports from other monorepo packages.

export * from './schemas/index.js';
export * from './types/index.js';
export * from './domain/index.js';
export * from './utils/index.js';
export * from './validator/schema-validator.js';
export * from './constants/auth-patterns.js';
export * from './constants/rules-constants.js';
export * from './utils/normalize-tc.js';
export * from './utils/prior-step.js';
