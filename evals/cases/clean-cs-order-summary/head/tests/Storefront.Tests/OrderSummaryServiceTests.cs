using Xunit;

namespace Storefront.Tests;

public class OrderSummaryServiceTests
{
    private static readonly Order PaidOrder = new("A-1001", "Paid", 59.90m, "EUR");

    [Fact]
    public async Task Combines_the_order_with_its_shipment()
    {
        var shipment = new Shipment("DHL", "JD014600006281", new DateOnly(2026, 3, 12));
        var service = new OrderSummaryService(
            new FakeOrders(Task.FromResult<Order?>(PaidOrder)), new FakeShipping(Task.FromResult<Shipment?>(shipment)));

        var summary = await service.GetAsync("c-7", "A-1001", CancellationToken.None);

        Assert.Equal(
            new OrderSummary("A-1001", "Paid", 59.90m, "EUR", "DHL", "JD014600006281", new DateOnly(2026, 3, 12)),
            summary);
    }

    [Fact]
    public async Task Returns_null_when_the_customer_has_no_such_order()
    {
        var service = new OrderSummaryService(
            new FakeOrders(Task.FromResult<Order?>(null)), new FakeShipping(Task.FromResult<Shipment?>(null)));

        Assert.Null(await service.GetAsync("c-7", "A-1001", CancellationToken.None));
    }

    [Fact]
    public async Task Asks_for_the_shipment_without_waiting_for_the_order()
    {
        var order = new TaskCompletionSource<Order?>(TaskCreationOptions.RunContinuationsAsynchronously);
        var shipping = new FakeShipping(Task.FromResult<Shipment?>(null));
        var service = new OrderSummaryService(new FakeOrders(order.Task), shipping);

        var pending = service.GetAsync("c-7", "A-1001", CancellationToken.None);
        Assert.Equal("A-1001", shipping.RequestedOrderId);
        Assert.False(pending.IsCompleted);

        order.SetResult(PaidOrder);
        var summary = await pending;
        Assert.NotNull(summary);
        Assert.Null(summary.TrackingNumber);
    }

    private sealed class FakeOrders(Task<Order?> result) : IOrderClient
    {
        public Task<Order?> GetOrderAsync(string customerId, string orderId, CancellationToken ct) => result;
    }

    private sealed class FakeShipping(Task<Shipment?> result) : IShippingClient
    {
        public string? RequestedOrderId { get; private set; }

        public Task<Shipment?> GetShipmentAsync(string orderId, CancellationToken ct)
        {
            RequestedOrderId = orderId;
            return result;
        }
    }
}
