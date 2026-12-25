import { DealerService } from './dealer.service';

describe('Dealer activity filtering', () => {
  it.each([
    { status: 'proactive', ids: ['twenty-one'], dealerId: 'twenty-one', count: 21 },
    { status: 'active', ids: ['one', 'twenty'], dealerId: 'twenty', count: 20 },
    { status: 'inactive', ids: ['one', 'twenty', 'twenty-one'], dealerId: 'zero', count: 0 },
  ] as const)('uses one association lookup for $status filtering and display', async ({
    status, ids, dealerId, count,
  }) => {
    const query = jest.fn().mockResolvedValue([
      { dealerId: 'one', electricianCount: 1 },
      { dealerId: 'twenty', electricianCount: 20 },
      { dealerId: 'twenty-one', electricianCount: 21 },
    ]);
    const list = {
      select: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getManyAndCount: jest.fn().mockResolvedValue([[{ id: dealerId, electricianCount: 999 }], 40]),
    };
    const service = new DealerService(
      { createQueryBuilder: () => list, query } as any,
      {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any,
    );

    const result = await service.findAll(
      2, 20, undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, false, false, status,
    );

    const matches = 'dealer.id = ANY(CAST(:activityDealerIds AS uuid[]))';
    expect(list.andWhere).toHaveBeenCalledWith(status === 'inactive' ? `NOT (${matches})` : matches, {
      activityDealerIds: ids,
    });
    expect(list.skip).toHaveBeenCalledWith(20);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(expect.any(String), [null]);
    expect(result).toMatchObject({
      data: [{ id: dealerId, electricianCount: count, activityStatus: status }],
      total: 40,
      page: 2,
    });
  });
});
