require "csv"

# One row per order, for the finance team's monthly close.
class OrderCsvExport
  HEADERS = %w[order_number placed_at status customer_account skus item_count total_cents].freeze

  def initialize(orders)
    @orders = orders
  end

  def to_csv
    CSV.generate do |csv|
      csv << HEADERS
      @orders.find_each do |order|
        csv << [
          order.number,
          order.placed_at.iso8601,
          order.status,
          order.customer.account_number,
          order.line_items.map { |item| item.product.sku }.join(" "),
          order.line_items.size,
          order.total_cents
        ]
      end
    end
  end
end
