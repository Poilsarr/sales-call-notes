import { NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import prisma from '@/lib/prisma';
import { z } from 'zod';
import { getUserByClerkId } from '@/lib/get-user';

const createActionItemSchema = z.object({
  task: z.string().min(1, 'Task is required').max(500),
  owner: z.string().max(200).default(''),
  due: z.string().nullable().optional(),
  timestamp: z.number().nullable().optional(),
  callId: z.string().optional(),
});

export async function GET() {
  try {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const user = await getUserByClerkId(userId);

    const items = await prisma.actionItem.findMany({
      where: user.teamId
        ? {
            call: {
              OR: [
                { userId: user.id },
                { teamId: user.teamId, sharedWithTeam: true },
              ],
            },
          }
        : {
            call: {
              userId: user.id,
            },
          },
      include: {
        call: { select: { id: true, filename: true, createdAt: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    return NextResponse.json({ items });
  } catch (error) {
    console.error('Action items GET error:', error);
    return NextResponse.json({ error: 'Failed to fetch action items' }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const user = await getUserByClerkId(userId);
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }

    const parsed = createActionItemSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Validation failed', details: parsed.error.flatten().fieldErrors },
        { status: 400 },
      );
    }

    const { task, owner, due, timestamp, callId } = parsed.data;

    let targetCallId = callId;
    if (!targetCallId) {
      const defaultCall = await prisma.call.findFirst({
        where: { userId: user.id },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      });
      if (!defaultCall) {
        return NextResponse.json(
          { error: 'No calls found. Create a call first.' },
          { status: 400 },
        );
      }
      targetCallId = defaultCall.id;
    }

    if (callId) {
      const targetCall = await prisma.call.findUnique({
        where: { id: callId },
        select: { userId: true, teamId: true, sharedWithTeam: true },
      });
      const ownCall = targetCall?.userId === user.id;
      const teamSharedCall = Boolean(
        targetCall?.sharedWithTeam && user.teamId && targetCall.teamId === user.teamId,
      );
      if (!targetCall || (!ownCall && !teamSharedCall)) {
        return NextResponse.json({ error: 'Call not found' }, { status: 404 });
      }
    }

    const item = await prisma.actionItem.create({
      data: {
        task,
        owner,
        due: due || null,
        timestamp: timestamp ?? null,
        callId: targetCallId,
      },
    });

    return NextResponse.json({ item }, { status: 201 });
  } catch (error) {
    console.error('Action items POST error:', error);
    return NextResponse.json({ error: 'Failed to create action item' }, { status: 500 });
  }
}
