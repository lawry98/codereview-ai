namespace Storefront;

public sealed record Order(string Id, string Status, decimal Total, string Currency);

public sealed record Shipment(string Carrier, string TrackingNumber, DateOnly? EstimatedDelivery);

/// <summary>HTTP client for the orders service.</summary>
public interface IOrderClient
{
    /// <returns>The order, or null if the customer has no order with that id.</returns>
    Task<Order?> GetOrderAsync(string customerId, string orderId, CancellationToken ct);
}

/// <summary>HTTP client for the shipping service.</summary>
public interface IShippingClient
{
    /// <returns>The shipment, or null if the order has not shipped yet.</returns>
    Task<Shipment?> GetShipmentAsync(string orderId, CancellationToken ct);
}
