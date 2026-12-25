import { NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import prisma from '@/lib/prisma';
import { z } from 'zod';
import { getUserByClerkId } from '@/lib/get-user';
import { logAuditAction } from '@/lib/audit-logger';
import { canManageCall } from '@/lib/call-access';

const updateActionItemSchema = z.object({
  task: z.string().min(1).max(500).optional(),
  owner: z.string().max(200).optional(),
  due: z.string().nullable().optional(),
  timestamp: z.number().nullable().optional(),
  status: z.enum(['PENDING', 'COMPLETED']).optional(),
});

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const user = await getUserByClerkId(userId);
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }

    const parsed = updateActionItemSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Validation failed', details: parsed.error.flatten().fieldErrors },
        { status: 400 },
      );
    }

    const existing = await prisma.actionItem.findUnique({
      where: { id },
      include: { call: { select: { userId: true, teamId: true, sharedWithTeam: true } } },
    });

    if (!existing) {
      return NextResponse.json({ error: 'Action item not found' }, { status: 404 });
    }

    const canEdit =
      existing.call.userId === user.id ||
      (existing.call.sharedWithTeam &&
        canManageCall({ id: user.id, teamId: user.teamId, teamRole: user.teamRole }, existing.call));
    if (!canEdit) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const data: Record<string, unknown> = {};
    if (parsed.data.task !== undefined) data.task = parsed.data.task;
    if (parsed.data.owner !== undefined) data.owner = parsed.data.owner;
    if (parsed.data.due !== undefined) data.due = parsed.data.due;
    if (parsed.data.timestamp !== undefined) data.timestamp = parsed.data.timestamp;
    if (parsed.data.status !== undefined) {
      data.status = parsed.data.status;
      if (parsed.data.status === 'COMPLETED') {
        data.completedAt = new Date();
      } else {
        data.completedAt = null;
      }
    }

    const item = await prisma.actionItem.update({
      where: { id },
      data,
    });

    await logAuditAction(user.id, 'UPDATE_ACTION_ITEM', id, 'ActionItem', { changes: parsed.data });

    return NextResponse.json({ item });
  } catch (error) {
    console.error('Action items PUT error:', error);
    return NextResponse.json({ error: 'Failed to update action item' }, { status: 500 });
  }
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const user = await getUserByClerkId(userId);

    const existing = await prisma.actionItem.findUnique({
      where: { id },
      include: { call: { select: { userId: true, teamId: true, sharedWithTeam: true } } },
    });

    if (!existing) {
      return NextResponse.json({ error: 'Action item not found' }, { status: 404 });
    }

    const canDelete =
      existing.call.userId === user.id ||
      (existing.call.sharedWithTeam &&
        canManageCall({ id: user.id, teamId: user.teamId, teamRole: user.teamRole }, existing.call));
    if (!canDelete) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    await prisma.actionItem.delete({ where: { id } });

    await logAuditAction(user.id, 'DELETE_ACTION_ITEM', id, 'ActionItem');

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Action items DELETE error:', error);
    return NextResponse.json({ error: 'Failed to delete action item' }, { status: 500 });
  }
}
