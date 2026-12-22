---
id: "<issue-number>"
status: approved   # approved: chưa cài đặt, test chấp nhận phải đỏ | done: đã cài đặt, phải xanh
size: S            # S | M; lớn hơn M thì chia nhỏ
---

# SPEC: <tiêu đề>

Cấu trúc theo `templates/SPEC.md` của agent-platform. Boss viết, Owner duyệt bằng cách merge PR spec.

## Problem
[Mô tả dựa trên bằng chứng.]

## Desired outcome
[Điều gì quan sát được sẽ khác đi?]

## Scope
- In:
- Out:

## Actors and workflow
[Mô tả luồng; chỉ thêm Mermaid khi giúp rõ hơn.]

## Functional requirements
- FR-01:

## Non-functional requirements
- Security:
- Reliability:
- Performance (chỉ yêu cầu đo được):
- Maintainability:

## Data and contracts
[Chỉ ghi trường, schema, interface đã xác minh hoặc đã duyệt.]

## Failure and edge cases
- [ ]

## Acceptance criteria
- [ ] **AC1**: Given / When / Then

## AC → test
| AC | Test ID | File |
|---|---|---|
| AC1 | AC1: mô tả | `tests/acceptance/<id>/x.test.ts` |

Tên test bắt đầu bằng mã AC: Vitest `test('AC1: mô tả', ...)`, pytest `def test_ac1_mo_ta():` (file `test_*.py`).
Không bọc test chấp nhận trong `describe`. Mẫu import động: xem `AGENTS.md`.

## Open questions and assumptions
- [TBD]

## Approval
- Human Owner:
- Date:
