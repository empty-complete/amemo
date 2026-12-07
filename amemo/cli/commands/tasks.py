"""Задачи агентам (разд. 6a.5): amemo tasks list — что поставлено и в каком состоянии, amemo tasks cancel — отменить.

Брать и закрывать задачи — дело модели через MCP (amemo_task_claim, amemo_task_done), у CLI этих команд нет. Отменить
может тот, кто поставил, или человек — это проверяет библиотека (amemo/tasks.py).
"""
from __future__ import annotations

from . import add, group


def register(sub, shared) -> None:
    tasks, inner = group(sub, shared, "tasks", "Manage agent tasks")
    tasks.set_defaults(run=run_tasks_list)             # amemo tasks — список
    p = add(inner, shared, "list", "List tasks by creation time", run_tasks_list)
    p.add_argument("--state", help="open, claimed, done, cancelled")
    p.add_argument("--object", help="Filter by object UUID")
    p = add(inner, shared, "cancel", "Cancel an open or claimed task (task creator or person)", run_tasks_cancel)
    p.add_argument("task", metavar="ID", help="Task ID")


def task_line(task: dict) -> str:
    line = f"{task['id']}  {task['kind']}  {task['state']}  obj:{task['object']} v{task['version']}"
    if task["claimed_by"]:
        line += f"  claimed by {task['claimed_by']} until {task['claimed_until']}"
    line += f"  (created by {task['created_by']})"
    if task["note"]:
        line += f" — {task['note']}"
    return line


def run_tasks_list(ctx, args) -> int:
    from ... import api

    found = api.task_list(ctx.connect(), state=getattr(args, "state", None), object=getattr(args, "object", None))
    ctx.emit(found, lambda rows: "\n".join(task_line(t) for t in rows) or "No tasks.")
    return 0


def run_tasks_cancel(ctx, args) -> int:
    from ... import api

    done = api.task_cancel(ctx.connect(), args.task, agent=ctx.agent)
    ctx.emit(done, f"Cancelled task {done['id']}.")
    return 0
