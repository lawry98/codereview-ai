class Order < ApplicationRecord
  belongs_to :customer
  has_many :line_items, dependent: :destroy

  enum :status, { pending: "pending", paid: "paid", shipped: "shipped", refunded: "refunded" }, validate: true

  validates :number, presence: true, uniqueness: true

  scope :placed_between, ->(period) { where(placed_at: period) }
  scope :with_details, -> { includes(:customer, line_items: :product) }
end
