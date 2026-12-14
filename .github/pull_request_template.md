## What

<!-- Story / epic / sprint, or what changed in the framework -->

- Sprint: 
- Epic: 
- Story: 

## Checklist

- [ ] Specs live under `framework/tests/generated/<STORY-KEY>/` (generated) or the matching type folder (hand-written)
- [ ] Every test has a type tag (`@smoke` `@e2e` `@regression` …) and `@sprint-` / `@epic-` / `@story-` tags
- [ ] No `waitForTimeout`, no raw CSS/XPath in specs (use page objects / `getByRole`)
- [ ] Mutating tests are tagged `@destructive`
- [ ] Ran locally or from the TestForge UI; link the run below
- [ ] Visual baseline changes reviewed image by image

## Last TestForge run

<!-- Filled in automatically when raised from TestForge -->
