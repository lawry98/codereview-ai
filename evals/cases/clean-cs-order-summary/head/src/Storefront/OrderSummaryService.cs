namespace Storefront;

public sealed record OrderSummary(
    string OrderId,
    string Status,
    decimal Total,
    string Currency,
    string? Carrier,
    string? TrackingNumber,
    DateOnly? EstimatedDelivery);

/// <summary>Builds the order panel of the account page from the orders and shipping services.</summary>
public sealed class OrderSummaryService(IOrderClient orders, IShippingClient shipping)
{
    /// <returns>The summary, or null if the customer has no order with that id.</returns>
    public async Task<OrderSummary?> GetAsync(string customerId, string orderId, CancellationToken ct)
    {
        var orderTask = orders.GetOrderAsync(customerId, orderId, ct);
        var shipmentTask = shipping.GetShipmentAsync(orderId, ct);
        await Task.WhenAll(orderTask, shipmentTask);

        var order = orderTask.Result;
        if (order is null)
        {
            return null;
        }

        var shipment = shipmentTask.Result;
        return new OrderSummary(
            order.Id,
            order.Status,
            order.Total,
            order.Currency,
            shipment?.Carrier,
            shipment?.TrackingNumber,
            shipment?.EstimatedDelivery);
    }
}
