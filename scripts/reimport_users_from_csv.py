#!/usr/bin/env python3
"""
备份当前用户 → 删除除保留邮箱外的用户 → 按 CSV 重新导入（与 /api/users/import 一致：密码=工号，角色=employee）。

警告：删除用户会级联删除其拥有的课程分类、考试分类、知识库分类等（见 schema ON DELETE CASCADE）。
请先在测试环境验证；生产环境务必先备份整库。

用法：
  cd 项目根目录
  .venv/bin/pip install -r server/requirements.txt
  .venv/bin/python scripts/reimport_users_from_csv.py \\
    --csv server/data/users_reimport.csv \\
    --keep-email admin@company.com \\
    --restore-roles

--restore-roles：按备份 JSON 中的邮箱恢复角色（仅当导入后仍存在该邮箱时）。
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import sys
from datetime import datetime, timezone

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
sys.path.insert(0, os.path.join(ROOT, 'server'))

import db  # noqa: E402


def backup_users(path: str) -> None:
    users = db.list_users()
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(users, f, ensure_ascii=False, indent=2)
    print(f'已备份 {len(users)} 条用户到: {path}')


def delete_users_except(emails: list[str]) -> int:
    if not emails:
        raise SystemExit('必须至少指定一个 --keep-email，避免误删全部账号')
    conn = db.get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                'DELETE FROM users WHERE email NOT IN %s',
                (tuple(emails),),
            )
            n = cur.rowcount
            conn.commit()
            return n
    finally:
        db.put_conn(conn)


def import_row(eid: str, name: str, email: str, job: str, center: str, dept: str, sub: str) -> str:
    """返回 'created' | 'skipped' | 'updated'"""
    email = email.strip()
    eid = eid.strip()
    if not eid or not email:
        return 'skipped'
    if db.email_exists(email):
        row = db.find_user_by_email(email)
        if not row:
            return 'skipped'
        uid = str(row['id'])
        db.update_user(
            uid,
            {
                'name': name or eid,
                'employee_id': eid,
                'center': center or '',
                'department': dept or '',
                'sub_department': sub or '',
                'job_title': job or '',
            },
        )
        return 'updated'
    if db.find_user_by_employee_id(eid):
        return 'skipped'
    db.create_user(
        name=name or eid,
        email=email,
        password=eid,
        role='employee',
        employee_id=eid,
        center=center or '',
        department=dept or '',
        sub_department=sub or '',
        job_title=job or '',
        must_change_password=True,
    )
    return 'created'


def load_csv(path: str):
    with open(path, 'r', encoding='utf-8-sig', newline='') as f:
        r = csv.reader(f)
        header = next(r, None)
        if not header:
            raise SystemExit('CSV 为空')
        for row in r:
            while len(row) < 7:
                row.append('')
            yield [x.strip() for x in row[:7]]


def restore_roles(backup_path: str) -> int:
    with open(backup_path, 'r', encoding='utf-8') as f:
        old = json.load(f)
    n = 0
    for u in old:
        email = (u.get('email') or '').strip()
        role = u.get('role')
        if not email or role not in ('admin', 'sub_admin', 'employee'):
            continue
        row = db.find_user_by_email(email)
        if not row:
            continue
        if row.get('role') == role:
            continue
        db.update_user(str(row['id']), {'role': role})
        n += 1
    return n


def main() -> None:
    p = argparse.ArgumentParser(description='备份用户、删除非保留账号、按 CSV 导入')
    p.add_argument('--csv', required=True, help='用户 CSV：工号,姓名,邮箱,职位,中心,部门,子部门')
    p.add_argument(
        '--keep-email',
        action='append',
        default=[],
        metavar='EMAIL',
        help='保留不删除的邮箱（可多次指定，如主管理员）',
    )
    p.add_argument('--restore-roles', action='store_true', help='从备份文件按邮箱恢复角色')
    p.add_argument('--yes', action='store_true', help='跳过确认（自动化脚本用）')
    args = p.parse_args()

    csv_path = args.csv if os.path.isabs(args.csv) else os.path.join(ROOT, args.csv)
    if not os.path.isfile(csv_path):
        raise SystemExit(f'找不到 CSV: {csv_path}')

    db.init_db()

    ts = datetime.now(timezone.utc).strftime('%Y%m%d_%H%M%S')
    backup_path = os.path.join(ROOT, 'server', 'data', f'users_backup_{ts}.json')
    os.makedirs(os.path.dirname(backup_path), exist_ok=True)

    if not args.yes:
        print('将执行：备份全部用户 → 删除非保留邮箱用户 → 从 CSV 导入。')
        print('保留邮箱:', args.keep_email or '（未指定，将报错）')
        print('CSV:', csv_path)
        s = input('输入 YES 继续: ')
        if s.strip() != 'YES':
            print('已取消')
            return

    backup_users(backup_path)

    deleted = delete_users_except(args.keep_email)
    print(f'已删除（级联相关数据）{deleted} 条用户记录（保留 {len(args.keep_email)} 个邮箱）')

    stats = {'created': 0, 'updated': 0, 'skipped': 0}
    for eid, name, email, job, center, dept, sub in load_csv(csv_path):
        r = import_row(eid, name, email, job, center, dept, sub)
        stats[r] = stats.get(r, 0) + 1

    print('导入结果:', stats)

    if args.restore_roles:
        n = restore_roles(backup_path)
        print(f'已按备份恢复 {n} 个用户的角色')

    print('备份文件:', backup_path)


if __name__ == '__main__':
    main()
