# AGENTS.md — Clutchify Development Guidelines

> This file is the central development context and coding guideline for the Clutchify project.
> Every AI coding agent MUST read this file before performing any task.

---

# 1. MANDATORY FIRST STEP

Before doing anything, you MUST:

1. Read this `AGENTS.md` file entirely.
2. Understand the project context, architecture and development conventions.
3. Check the existing project structure only when necessary.
4. Identify the relevant files before modifying anything.
5. Reuse existing implementations whenever possible.

**IMPORTANT:**
- Never start coding before reading this file.
- Never perform a full project scan for every request.
- Do not repeatedly analyze files whose structure and purpose are already documented.
- Avoid unnecessary file reads and terminal commands.
- Use existing project knowledge and documentation.
- Only inspect additional files when the task requires it.
- If the project structure changes, update this document accordingly.

The objective is to save tokens, reduce unnecessary analysis and maintain consistent development practices.

# 2. PROJECT CONTEXT

## Project name
Clutchify

## Description
Clutchify is a Discord bot designed to simplify and professionalize esports community management.

Its objective is to provide a complete esports management platform directly inside Discord.

## Main features

- Tournament creation and management.
- Player registration and management.
- Team and roster management.
- Match scheduling and event management.
- Tournament brackets and results.
- Custom player cards.
- Game-specific statistics through external APIs.
- Discord commands and interactive interfaces.

## Development philosophy

Clutchify must be:
- Modular.
- Scalable.
- Maintainable.
- Secure.
- Efficient.
- Easy to extend with new games and features.

Do not introduce unnecessary complexity.

# 3. CODING LANGUAGE AND COMMENT RULES

**All code comments MUST be written in English.**

This rule applies to:
- File header comments.
- Function descriptions.
- Inline comments.
- TODO and FIXME comments.
- Documentation inside source files.

Never write code comments in French.

User-facing Discord messages can be written in French or English depending on the existing implementation.

## File header convention

Every new source file MUST start with a descriptive header comment.

The header must explain:
- File name.
- Main purpose.
- Responsibilities.
- Important dependencies or interactions when relevant.

Example:

```javascript
/**
 * File: playerStats.js
 * Description: Handles player statistics retrieval and processing.
 * Responsibilities:
 * - Fetch player statistics from the external API.
 * - Normalize API responses.
 * - Handle API errors.
 */
```

Adapt the syntax to the programming language being used.

Do not add excessive comments explaining obvious code.

## Function documentation

Use concise documentation for:
- Public functions.
- Complex business logic.
- API integrations.
- Important data transformations.

Avoid comments that simply repeat what the code already says.

# 4. CODE QUALITY RULES

Always follow these principles:

- Keep functions small and focused.
- Avoid duplicated code.
- Use descriptive variable and function names.
- Prefer reusable services and utilities.
- Separate business logic from Discord commands.
- Handle errors explicitly.
- Validate external input.
- Avoid hardcoded secrets and credentials.
- Never expose API keys or sensitive information.
- Avoid unnecessary dependencies.
- Follow the existing project conventions.

Do not refactor unrelated code just because you notice something that could be improved.

# 5. PROJECT ARCHITECTURE

Clutchify must use a modular architecture.

Game integrations must remain separated.

Each game must have its own:
- API client.
- Statistics services.
- Data processing.
- Commands.
- Configuration.
- Error handling.

Shared functionality belongs in common core modules.

A failure in one game integration must never break other game integrations.

Before creating a new module, check whether an equivalent implementation already exists.

The actual project structure is the source of truth. Never assume that an example architecture is already implemented.

# 6. API INTEGRATION RULES

When implementing external APIs:

- Prefer official APIs whenever possible.
- Verify API documentation before implementation.
- Respect rate limits.
- Implement appropriate caching.
- Handle timeouts and network errors.
- Validate API responses.
- Keep credentials in environment variables.
- Never invent API endpoints or response structures.
- Never fabricate player statistics.

If an API has limitations, document them clearly.

# 7. GIT AND TEAMWORK

Clutchify is developed by multiple contributors.

Git branches are mandatory.

Branch conventions:

- `main`: stable production code.
- `develop`: integration branch.
- `feature/feature-name`: new functionality.
- `fix/bug-name`: bug fixes.
- `refactor/refactor-name`: code restructuring.

Rules:

- Never work directly on `main`.
- Never overwrite another developer's work.
- Never force-push without explicit authorization.
- Keep commits focused.
- Avoid modifying unrelated files.
- Do not merge branches without authorization.
- Check the current branch and working tree before making changes.
- Never discard uncommitted changes belonging to another contributor.

# 8. TOKEN AND CONTEXT OPTIMIZATION

Efficiency is a priority.

To avoid wasting tokens:

1. Read this document first.
2. Use the documented architecture instead of rediscovering it.
3. Inspect only files relevant to the requested task.
4. Avoid dumping entire files when a specific section is sufficient.
5. Avoid repeating explanations already established.
6. Do not generate unnecessary documentation.
7. Do not rewrite working code without a concrete reason.
8. Prefer concise implementation plans.
9. Reuse existing utilities, services and components.
10. Do not perform repeated full-project scans.

When the task is clear and the necessary context is available, proceed directly.

Ask questions only when a missing detail genuinely blocks implementation.

# 9. CHANGE MANAGEMENT

Before modifying code:

- Identify